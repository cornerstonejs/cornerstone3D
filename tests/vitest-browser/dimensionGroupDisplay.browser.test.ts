import { context } from '@cornerstonejs/tools';
import {
  annotation as lockAnnotations,
  segmentation as lockSegmentations,
  setReadOnly,
} from '@cornerstonejs/tools';
import { afterEach, describe, expect, test } from 'vitest';
import {
  RenderingEngine,
  cornerstoneStreamingDynamicImageVolumeLoader,
  getEnabledElementByViewportId,
  cache,
  eventTarget,
  metaData,
  displaySetRegistry,
  imageLoader,
  volumeLoader,
  utilities,
  Enums as Core,
  type PlanarViewport,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  synchronizers,
  SynchronizerManager,
  ToolGroupManager,
  addTool,
  PanTool,
  ZoomTool,
  WindowLevelTool,
  RegionSegmentTool,
  ClickSegmentTool,
  LabelMapEditWithContourTool,
  annotation,
  RectangleROIThresholdTool,
  RectangleROIStartEndThresholdTool,
  CircleROIStartEndThresholdTool,
  PaintFillTool,
  RectangleScissorsTool,
  CircleScissorsTool,
  BrushTool,
  LengthTool,
  ProbeTool,
  LabelTool,
  SegmentBidirectionalTool,
  Enums,
  display,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { getConfig, setConfig } from '../../packages/tools/src/config';
import type { ScopeResolver } from '../../packages/tools/src/display/types';
import {
  mountLoupeSource,
  syncLoupeWithSource,
} from '../../packages/tools/src/utilities/magnifyLoupe';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseDragPath,
  mouseDrag,
  renderAndWait,
  setupTools,
  type ToolsContext,
} from './harness';

declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    cardiacPhase: 'same';
    cardiacOrStatic: boolean;
  }
}

let ctx: ToolsContext;
let study: ReturnType<typeof createStudy>;
let second: HTMLDivElement;
const target = { segmentationId: 'phases', segmentIndex: 1 };

afterEach(() => {
  ctx?.cleanup();
  study?.dispose();
  second?.remove();
  ctx = study = second = undefined;
});

function intensity(pane: PlanarViewport | VolumeViewport3D) {
  const canvas = pane.canvas;
  const copy = document.createElement('canvas').getContext('2d');
  copy.drawImage(
    canvas,
    Math.floor(canvas.width / 2),
    Math.floor(canvas.height / 2),
    1,
    1,
    0,
    0,
    1,
    1
  );
  return copy.getImageData(0, 0, 1, 1).data[0];
}

async function pair(
  threeD = false,
  editWithContour = false,
  fill = false,
  coldFirstPhase?: number
) {
  const tool = fill
    ? PaintFillTool
    : editWithContour
      ? LabelMapEditWithContourTool
      : BrushTool;
  ctx = await setupTools({
    tools: [tool, SegmentBidirectionalTool],
    activeTool: tool.toolName,
    viewport: {
      skipDisplaySets: true,
      width: 220,
      height: 220,
      orientation: Core.OrientationAxis.AXIAL,
    },
  });
  if (!editWithContour && !fill)
    toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 3);
  study = createStudy();
  const displaySetId = coldFirstPhase ? 'custom-cine' : study.displaySetId;
  if (coldFirstPhase) {
    volumeLoader.registerVolumeLoader(
      'study4d',
      cornerstoneStreamingDynamicImageVolumeLoader
    );
    displaySetRegistry.add(displaySetId, {
      imageIds: study.imageIds,
      volumeId: 'study4d:' + study.displaySetId,
    });
  }
  second = document.createElement('div');
  second.style.cssText = 'width:220px;height:220px';
  document.body.appendChild(second);
  ctx.renderingEngine.enableElement({
    viewportId: 'second',
    type: threeD ? Core.ViewportType.VOLUME_3D : Core.ViewportType.PLANAR,
    element: second,
    defaultOptions: { orientation: Core.OrientationAxis.AXIAL },
  });
  const left = ctx.viewport;
  const right = ctx.renderingEngine.getViewport<
    PlanarViewport | VolumeViewport3D
  >('second');
  for (const [i, pane] of [left, right].entries()) {
    const voiRange = { lower: 0, upper: 255 };
    if (pane.type === Core.ViewportType.PLANAR) {
      await pane.setDisplaySets({
        displaySetId,
        options: {
          role: 'source',
          orientation: coldFirstPhase
            ? Core.OrientationAxis.ACQUISITION
            : Core.OrientationAxis.AXIAL,
          renderBackend: Core.RenderBackends.GPU,
          textureMode: '3d',
        },
      });
      if (!coldFirstPhase) await pane.ensureVolume();
      pane.setDisplaySetAppearance(displaySetId, { voiRange });
    } else {
      await pane.setDisplaySets({ displaySetId, options: { role: 'source' } });
      pane.setDisplaySetAppearance(displaySetId, {
        blendMode: Core.BlendModes.MAXIMUM_INTENSITY_BLEND,
        voiRange,
      });
    }
    pane.setViewState({
      dimensionGroupNumber: coldFirstPhase === 20 ? 20 - i * 10 : (i + 1) * 10,
    });
    await renderAndWait(pane.element, pane);
  }
  return { left, right };
}

test.each([10, 20])(
  'first opens phase %i with a custom 4D scheme and keeps the second pane independent',
  async (phase) => {
    const { left, right } = await pair(false, false, false, phase);
    for (const [pane, group] of [
      [left, phase],
      [right, 30 - phase],
    ] as const) {
      if (pane.type !== Core.ViewportType.PLANAR) {
        throw new Error('Expected two planar viewports');
      }
      expect(pane.getNumberOfSlices()).toBe(5);
      expect(pane.getViewReference().dimensionGroupNumber).toBe(group);
      expect(pane.getImageData().voxelManager.getAtIJK(32, 32, 2)).toBe(
        group * 7
      );
      expect(Math.abs(intensity(pane) - group * 7)).toBeLessThan(3);
      const previous = pane.getViewState();
      expect(() =>
        pane.setViewState({
          dimensionGroupNumber: 21,
          rotation: (previous.rotation ?? 0) + 90,
        })
      ).toThrow(RangeError);
      expect(pane.getViewState()).toEqual(previous);
    }
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(
      study.imageIds
    );
    masks
      .slice((phase - 1) * 5, phase * 5)
      .forEach((mask) => mask.getPixelData().fill(1));
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        segments: { 1: { color: [255, 0, 0] } },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: study.imageIds,
          },
        },
      },
    ]);
    await renderAndWait(left.element, left);
    await expect.poll(() => intensity(left)).toBeGreaterThan(phase * 7 + 5);
    expect(Math.abs(intensity(right) - (30 - phase) * 7)).toBeLessThan(3);
    try {
      toolUtilities.cine.playClip(left.element, { framesPerSecond: 4 });
      await expect
        .poll(() => left.getViewReference().dimensionGroupNumber)
        .not.toBe(phase);
      expect(right.getViewReference().dimensionGroupNumber).toBe(30 - phase);
    } finally {
      toolUtilities.cine.stopClip(left.element);
    }
  }
);

test.each(
  [CircleScissorsTool, RectangleScissorsTool].map(
    (Tool) => [Tool.toolName, Tool] as const
  )
)(
  'discards a %s outline if the source phase changes before pointer up',
  async (toolName, Tool) => {
    const { left } = await pair();
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(
      study.imageIds
    );
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        segments: { 1: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((mask) => mask.imageId),
            referencedImageIds: study.imageIds,
          },
        },
      },
    ]);
    const { element, toolGroup } = ctx;
    addTool(Tool);
    toolGroup.addTool(toolName);
    toolGroup.setToolPassive(BrushTool.toolName);
    toolGroup.setToolActive(toolName, { bindings: [{ mouseButton: 1 }] });
    const scissors = toolGroup.getToolInstance(toolName) as InstanceType<
      typeof Tool
    >;
    const painted = () => masks.some((m) => m.getPixelData().some(Boolean));
    await renderAndWait(element, left);
    dispatchMouseDownOnElement(element, [93, 92], 1);
    dispatchMouseMoveOnDocument(element, [129, 133], 1);
    expect(scissors.isDrawing).toBe(true);
    left.setViewState({ dimensionGroupNumber: 20 });
    dispatchMouseUpOnDocument(element, [129, 133]);
    expect(scissors.isDrawing).toBe(false);
    expect(painted()).toBe(false);
    await renderAndWait(element, left);
    mouseDrag(element, [93, 92], [129, 133]);
    await expect.poll(painted).toBe(true);
    expect(
      masks.slice(0, 95).every((m) => !m.getPixelData().some(Boolean))
    ).toBe(true);
  }
);

test('keeps original group numbers for a mask covering only groups 10 and 20 of the scan', async () => {
  const { left, right } = await pair();
  const references = [
    ...study.imageIds.slice(45, 50),
    ...study.imageIds.slice(95),
  ];
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(references);
  const { segmentationId } = target;
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          referencedImageIds: references,
          imageIds: masks.map((m) => m.imageId),
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const view = context.forViewport(left);
  const visible = () => view.inspect({ segmentationId }).visible;
  const labelmap =
    toolUtilities.segmentation.getOrCreateSegmentationVolume(segmentationId);
  const frames = (v: typeof right) =>
    utilities.getViewportVolume(v, labelmap).imageIds;
  expect(frames(right)).toEqual(masks.slice(5).map((m) => m.imageId));
  expect(frames(left)).toEqual(masks.slice(0, 5).map((m) => m.imageId));
  const painted = (from: number) =>
    masks
      .slice(from, from + 5)
      .some((mask) => mask.getPixelData().some(Boolean));
  const seen = [];
  const onChange = (e) => seen.push(e.detail.dimensionGroupNumber);
  eventTarget.addEventListener(
    Enums.Events.SEGMENTATION_DATA_MODIFIED,
    onChange
  );
  try {
    const actors = () =>
      left.getActors().filter((a) => a.representationUID).length;
    await expect.poll(actors).toBe(1);
    expect(visible()).toBe(true);
    expect(view.check('paint', target)).toEqual({ allowed: true });
    mouseDrag(left.element, [95, 111], [130, 111], { steps: 3 });
    await expect.poll(() => painted(0)).toBe(true);
    expect(painted(5)).toBe(false);
    expect(seen).toContain(10);
    const contours = () =>
      toolUtilities.contours.generateContourSetsFromLabelmap({
        segmentation: segmentation.state.getSegmentation(segmentationId),
        viewport: left,
      });
    const indices = () =>
      toolUtilities.segmentation.getUniqueSegmentIndices(segmentationId, left);
    expect(indices()).toEqual([1]);
    expect(await contours()).toMatchObject([
      { metadata: { referencedImageId: study.imageIds[47] } },
    ]);
    left.setViewState({ dimensionGroupNumber: 1 });
    expect(visible()).toBe(false);
    expect(view.check('paint', target).allowed).toBe(false);
    await expect.poll(actors).toBe(0);
    expect(indices()).toEqual([]);
    expect(await contours()).toEqual([]);
    expect(utilities.getViewportVolume(left, labelmap).imageIds).toEqual([]);
    seen.length = 0;
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect(painted(0)).toBe(false);
    expect(seen).toContain(10);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
    expect(painted(0)).toBe(true);
    expect(painted(5)).toBe(false);
    expect(study.volume.dimensionGroupNumber).toBe(1);
  } finally {
    eventTarget.removeEventListener(
      Enums.Events.SEGMENTATION_DATA_MODIFIED,
      onChange
    );
  }
});

test('requires known phase for custom equality and permits static masks by explicit comparison', async () => {
  const { left, right } = await pair();
  const other = createStudy(
    'second-cine',
    study.volume.metadata.FrameOfReferenceUID
  );
  const phase: ScopeResolver = ({ displaySetId, dimensionGroupNumber }) => {
    if (dimensionGroupNumber == null) return;
    if (displaySetId === study.displaySetId) return 'ED';
    if (displaySetId === other.displaySetId)
      return dimensionGroupNumber === 10 ? 'ED' : 'ES';
  };
  const remove = display.addScopeKey('cardiacPhase', phase);
  const removeShared = display.addScopeKey('cardiacOrStatic', {
    matches: ({ reference, target }) =>
      reference.dimensionGroupNumber == null ||
      (phase(reference) != null && phase(reference) === phase(target)),
  });
  try {
    const views = [left, right].map((viewport) =>
      context.forViewport(viewport)
    );
    const masks = ['allPhases', 'singleMask'];
    for (const view of views)
      view.scope.configure({ segmentation: { cardiacPhase: 'same' } });
    for (const [n, segmentationId] of masks.entries()) {
      const referencedImageIds = n
        ? other.imageIds.slice(45, 50)
        : other.imageIds;
      const images =
        imageLoader.createAndCacheDerivedLabelmapImages(referencedImageIds);
      segmentation.addSegmentations([
        {
          segmentationId,
          segments: { 1: {} },
          representation: {
            type: Enums.SegmentationRepresentations.Labelmap,
            data: {
              imageIds: images.map((image) => image.imageId),
              referencedImageIds,
              referencedVolumeId: other.volume.volumeId,
            },
          },
        },
      ]);
    }
    const groups = () =>
      views.map((view) =>
        masks.map((segmentationId) => view.inspect({ segmentationId }).eligible)
      );
    expect(groups()).toEqual([
      [true, false],
      [false, false],
    ]);
    for (const view of views)
      view.scope.configure({ segmentation: { cardiacOrStatic: true } });
    expect(groups()).toEqual([
      [true, true],
      [false, true],
    ]);
    right.setViewState({ dimensionGroupNumber: 10 });
    left.setViewState({ dimensionGroupNumber: 20 });
    expect(groups()).toEqual([
      [false, true],
      [true, true],
    ]);
    expect(other.volume.dimensionGroupNumber).toBe(1);
  } finally {
    removeShared();
    remove();
    other.dispose();
  }
});

async function growCutPair() {
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  const index = 22 * 64 + 30;
  const frame = masks[47].voxelManager;
  frame.setAtIndex(index - 1, 255);
  frame.setAtIndex(index + 1, 1);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 255: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
          referencedVolumeId: study.volume.volumeId,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  await expect
    .poll(() => left.getActors().filter((a) => a.representationUID).length)
    .toBe(1);
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 255);
  lockSegmentations
    .get(target.segmentationId)
    ?.segment(target.segmentIndex)
    ?.lock();
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.clear();
  return { left, right, frame, index, history, peer: masks[97].voxelManager };
}

test('click segment samples the visible group and never treats 255 as scratch space', async () => {
  const { left, peer, frame, index, history } = await growCutPair();
  const tool = new ClickSegmentTool();
  const segmentationData = tool['getLabelmapSegmentationData'](left);
  expect(segmentationData).toMatchObject({
    segmentIndex: 255,
    referencedVolumeId: study.volume.volumeId,
  });
  const data = {
    viewport: left,
    segmentation: segmentationData,
    metadata: left.getViewReference(),
    current: tool['captureTarget'](left, segmentationData),
  };
  const fill = () =>
    tool['fillWithRange'](
      {
        ijkStart: [30, 22, 2],
        min: 249,
        max: 251,
        diagnostics: {
          neighborhoodMean: 250,
          neighborhoodStdDev: 1,
          clickedVoxelValue: 250,
          positiveStdDevMultiplier: 1,
          neighborhoodRadius: 1,
        },
      },
      data
    );
  const owned = await fill();
  expect(owned?.has(2 * 4096 + index)).toBe(true);
  expect(owned?.has(2 * 4096 + index - 1)).toBe(false);
  expect(frame.getAtIndex(index)).toBe(255);
  expect(frame.getAtIndex(index + 1)).toBe(1);
  expect(peer.getAtIndex(index)).toBe(0);
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(frame.getAtIndex(index)).toBe(0);
  expect(frame.getAtIndex(index - 1)).toBe(255);
  left.setViewState({ dimensionGroupNumber: 20 });
  expect(await fill()).toBeUndefined();
  expect(peer.getAtIndex(index)).toBe(0);
});

test('grows multiple seeds with WebGPU in the displayed group, preserving protected labels', async ({
  skip,
}) => {
  const gpu = navigator.gpu;
  if (!(await gpu?.requestAdapter()))
    return skip('No WebGPU adapter available');
  const { left, peer, frame, index, history } = await growCutPair();
  const destination = {
    segmentationId: target.segmentationId,
    segmentIndex: 255,
  };
  expect(
    await toolUtilities.segmentation.growCut.run(destination, {
      viewport: left,
      recordHistory: true,
      windowSize: 3,
    })
  ).toBe(true);
  expect(frame.getAtIndex(index - 2)).toBe(255);
  expect(frame.getAtIndex(index + 1)).toBe(1);
  expect(frame.getAtIndex(index + 2)).toBe(0);
  expect(peer.getAtIndex(index - 2)).toBe(0);
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  expect(frame.getAtIndex(index - 2)).toBe(0);
  expect(frame.getAtIndex(index - 1)).toBe(255);
  lockSegmentations
    .get(target.segmentationId)
    ?.segment(target.segmentIndex)
    ?.unlock();
  expect(
    await toolUtilities.segmentation.growCut.run(destination, {
      viewport: left,
      recordHistory: true,
      windowSize: 3,
    })
  ).toBe(true);
  expect(frame.getAtIndex(index + 2)).toBe(1);
  expect(frame.getAtIndex(index - 2)).toBe(255);
  expect(history.undo()).toBe(true);
  expect(frame.getAtIndex(index + 2)).toBe(0);
  expect(frame.getAtIndex(index - 2)).toBe(0);
});

test('GrowCut refines only its own result and rejects stale jobs and other tool instances', async () => {
  const { left, peer, frame, index, history } = await growCutPair();
  const { volumeId } = study.volume;
  const output = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    viewport: left,
  });
  expect(output.referencedImageIds).toEqual(study.imageIds.slice(45, 50));
  const crop = utilities.createSubVolume(
    volumeId,
    { minX: 29, maxX: 34, minY: 21, maxY: 23, minZ: 1, maxZ: 3 },
    { viewport: left, targetBuffer: { type: 'Float32Array' } }
  );
  expect(crop.voxelManager.getAtIndex(25)).toBe(250);
  let finish: () => void;
  let wait = false;
  // Replace only GPU inference. Use the actual derived geometry and tool path.
  class Region extends RegionSegmentTool {
    protected async getGrowCutLabelmap(request) {
      expect(request.options).toMatchObject({
        positiveSeedValue: 1,
        negativeSeedValue: 2,
      });
      if (wait)
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return crop;
    }
    start() {
      const data = this.getLabelmapSegmentationData(left);
      this.growCutData = {
        viewport: left,
        metadata: left.getViewReference(),
        segmentation: data,
        circleCenterPoint: [30, 22, 2],
        circleBorderPoint: [32, 22, 2],
        current: this.captureTarget(left, data),
      };
      return this.runGrowCut();
    }
  }
  const tool = new Region();
  const other = new Region();
  const voxels = crop.voxelManager;
  voxels.setCompleteScalarDataArray(new Float32Array(6 * 3 * 3));
  for (const i of [25, 26, 27]) voxels.setAtIndex(i, 1);
  voxels.setAtIndex(28, 2);
  expect(await tool.start()).toBe(true);
  expect(frame.getAtIndex(index)).toBe(255);
  expect(frame.getAtIndex(index + 1)).toBe(1);
  expect(frame.getAtIndex(index + 2)).toBe(255);
  expect(frame.getAtIndex(index + 3)).toBe(0);
  expect(frame.getAtIndex(index - 1)).toBe(255);
  expect(peer.getAtIndex(index)).toBe(0);
  voxels.setAtIndex(27, 0);
  other.shrink();
  await new Promise((r) => requestAnimationFrame(r));
  expect(frame.getAtIndex(index + 2)).toBe(255);
  tool.shrink();
  await expect.poll(() => frame.getAtIndex(index + 2)).toBe(0);
  expect(frame.getAtIndex(index - 1)).toBe(255);
  expect(history.undo()).toBe(true);
  expect(frame.getAtIndex(index + 2)).toBe(255);
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
  wait = true;
  const job = tool.start();
  left.setViewState({ dimensionGroupNumber: 20 });
  finish();
  expect(await job).toBe(false);
  expect(frame.getAtIndex(index)).toBe(0);
  expect(peer.getAtIndex(index)).toBe(0);
  expect(history.canUndo).toBe(false);
});

test('interpolates a binary segment on group 10 in a real worker and accepts the preview as one step', async () => {
  const { interpolate } = await import(
    '../../packages/labelmap-interpolation/src'
  );
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  const index = 31 * 64 + 30;
  for (const frame of [46, 48]) {
    for (let y = 25; y <= 37; y++)
      for (let x = 23; x <= 36; x++) {
        masks[frame].voxelManager.setAtIndex(y * 64 + x, 255);
      }
  }
  masks[47].voxelManager.setAtIndex(index + 1, 1);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 255: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  setReadOnly(target, true);
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.clear();
  const view = context.forViewport(left);
  const edit = { segmentationId, segmentIndex: 255 };
  expect(view.check('paint', edit)).toEqual({ allowed: true });
  const configuration = {
    axis: 2,
    pipelinesBaseUrl: new URL(
      '/node_modules/@itk-wasm/morphological-contour-interpolation/dist/pipelines',
      location.origin
    ).href,
  };
  // A legacy request to preview must never fall through to an immediate edit.
  const legacy = { ...configuration, preview: true };
  expect(() =>
    interpolate({ ...edit, viewport: left, configuration: legacy })
  ).toThrow(/preview/);
  expect(masks[47].voxelManager.getAtIndex(index)).toBe(0);
  expect(
    await interpolate({ ...edit, viewport: left, preview: true, configuration })
  ).toBe(true);
  expect(!!segmentation.getPreview(left)).toBe(true);
  expect(masks[47].voxelManager.getAtIndex(index)).toBe(0);
  expect(history.canUndo).toBe(true);
  expect(history.undo()).toBe(true);
  expect(!!segmentation.getPreview(left)).toBe(false);
  expect(history.redo()).toBe(true);
  expect(segmentation.getPreview(left)?.accept()).toBe(true);
  expect(masks[47].voxelManager.getAtIndex(index)).toBe(255);
  expect(masks[47].voxelManager.getAtIndex(index + 1)).toBe(1);
  expect(masks[97].voxelManager.getAtIndex(index)).toBe(0);
  expect(history.undo()).toBe(true);
  expect(masks[47].voxelManager.getAtIndex(index)).toBe(0);
  expect(!!segmentation.getPreview(left)).toBe(true);
  expect(segmentation.getPreview(left)?.reject()).toBe(true);
  expect(history.canRedo).toBe(false);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(left)).toBeDefined();
  expect(history.redo()).toBe(true);
  expect(masks[47].voxelManager.getAtIndex(index)).toBe(0);
  expect(segmentation.getPreview(left)).toBeUndefined();
  expect(right.getViewReference().dimensionGroupNumber).toBe(20);
}, 25000);

test('projects only the preview of the phase displayed by the 3D pane', async () => {
  const { left, right } = await pair(true);
  const { segmentationId } = target;
  const references = [
    ...study.imageIds.slice(45, 50),
    ...study.imageIds.slice(95),
  ];
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(references);
  const view = context.forViewport(right);
  view.setDefaultStyle('Labelmap', { fillAlpha: 1, outlineWidth: 0 });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { color: [255, 0, 0] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          referencedImageIds: references,
          imageIds: masks.map((mask) => mask.imageId),
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const projected = () => right.getActors().some((a) => a.representationUID);
  expect(view.inspect({ segmentationId })).toMatchObject({
    eligible: true,
    visible: false,
    reason: 'representation',
  });
  await renderAndWait(right.element, right);
  expect(projected()).toBe(false);
  segmentation
    .get(segmentationId)
    .display.forViewport(right)
    .setRepresentation('Labelmap');
  await expect.poll(projected).toBe(true);
  await renderAndWait(right.element, right);
  const original = intensity(right);
  const edited = await segmentation.editSegmentMask(
    target,
    ({ mask }) => mask.fill(1),
    { viewport: left, preview: true }
  );
  expect(edited).toBe(true);
  const preview = segmentation.getPreview(left);
  expect(preview).toBeDefined();
  const committed = () => masks.some((m) => m.getPixelData().some(Boolean));
  expect(committed()).toBe(false);
  await renderAndWait(right.element, right);
  expect(intensity(right)).toBe(original);
  right.setViewState({ dimensionGroupNumber: 10 });
  await renderAndWait(right.element, right);
  await expect.poll(() => intensity(right)).toBeGreaterThan(180);
  expect(preview.reject()).toBe(true);
  await expect.poll(() => intensity(right)).toBeLessThan(120);
  expect(committed()).toBe(false);
  expect(study.volume.dimensionGroupNumber).toBe(1);
  segmentation
    .get(segmentationId)
    .display.forViewport(right)
    .resetRepresentation();
  await expect.poll(projected).toBe(false);
});

test('preserves an independent MIP phase across a resize', async () => {
  const { right } = await pair(true);
  right.resetViewStateForResize();
  expect(right.getViewReference().dimensionGroupNumber).toBe(20);
  expect(study.volume.dimensionGroupNumber).toBe(1);
});

test('thresholds the displayed phase and keeps protected neighbors and the other phase intact', async () => {
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  const pixel = 36 * 64 + 20;
  const below = masks[47].voxelManager;
  const above = masks[97].voxelManager;
  below.setAtIndex(pixel, 2);
  above.setAtIndex(pixel + 1, 2);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const labelmap =
    toolUtilities.segmentation.getOrCreateSegmentationVolume(segmentationId);
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  const sibling = { segmentationId, segmentIndex: 2 };
  const run = (overwrite = false, viewport: typeof right = left) =>
    toolUtilities.segmentation.thresholdVolumeByRange(
      labelmap,
      [{ volume: study.volume, lower: 69, upper: 71 }],
      {
        segmentationId,
        viewport,
        overwrite,
        recordHistory: true,
        boundsIJK: [
          [20, 21],
          [36, 36],
          [2, 2],
        ],
      }
    );
  setReadOnly(sibling, true);
  history.clear();
  study.volume.dimensionGroupNumber = 3;
  expect(run(true)).toBe(false);
  expect(below.getAtIndex(pixel)).toBe(2);
  expect(history.canUndo).toBe(false);
  expect(run()).toBe(labelmap);
  expect(below.getAtIndex(pixel)).toBe(2);
  expect(below.getAtIndex(pixel + 1)).toBe(1);
  expect(above.getAtIndex(pixel + 1)).toBe(2);
  expect(run()).toBe(false);
  left.setViewState({ dimensionGroupNumber: 20 });
  expect(history.undo()).toBe(true);
  expect(below.getAtIndex(pixel + 1)).toBe(0);
  expect(history.canUndo).toBe(false);
  expect(history.redo()).toBe(true);
  expect(below.getAtIndex(pixel + 1)).toBe(1);
  expect(above.getAtIndex(pixel + 1)).toBe(2);
  expect(study.volume.dimensionGroupNumber).toBe(3);
  setReadOnly(sibling, false);
  context.forViewport(right).configure({ collections: { default: 'view' } });
  expect(run(true, right)).toBe(false);
  expect(above.getAtIndex(pixel + 1)).toBe(2);
  left.setViewState({ dimensionGroupNumber: 10 });
  expect(run(true)).toBe(labelmap);
  expect(below.getAtIndex(pixel)).toBe(1);
  setReadOnly(sibling, true);
  expect(history.undo()).toBe(false);
  setReadOnly(sibling, false);
  expect(history.undo()).toBe(true);
  expect(below.getAtIndex(pixel)).toBe(2);
});

test('picks points and borders only in the phase selected by that viewport', async () => {
  const { left, right } = await pair();
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  const { segmentationId } = target;
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right])
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: segmentationId });
  const grid =
    toolUtilities.segmentation.getOrCreateSegmentationVolume(segmentationId);
  const world = left.canvasToWorld([110, 110]);
  const [x, y, z] = utilities.transformWorldToIndex(grid.imageData, world);
  const pixels = utilities.getViewportVolume(left, grid).voxelManager;
  pixels.setAtIJK(x, y, z, 1);
  for (const viewport of [left, right]) {
    const expected = viewport === left ? 1 : undefined;
    expect(
      toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
        segmentationId,
        world,
        { viewport }
      )
    ).toBe(expected);
    expect(
      toolUtilities.segmentation.getSegmentIndexAtLabelmapBorder(
        segmentationId,
        world,
        { viewport, searchRadius: 5 }
      )
    ).toBe(expected);
  }
});

test('paint fill targets the active phase, refuses a locked segment and commits a single step', async () => {
  const { left } = await pair(false, false, true);
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  context
    .forViewport(left)
    .configure({ activeSegmentationId: target.segmentationId });
  await expect
    .poll(() => left.getActors().filter((a) => a.representationUID).length)
    .toBe(1);
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  const hasPaint = (group: number) =>
    masks
      .slice((group - 1) * 5, group * 5)
      .some((m) => m.getPixelData().some(Boolean));
  const fill = () =>
    mouseDrag(left.element, [111, 111], [124, 111], { steps: 2 });
  study.volume.dimensionGroupNumber = 3;
  lockSegmentations
    .get(target.segmentationId)
    ?.segment(target.segmentIndex)
    ?.lock();
  fill();
  expect(masks.some((m) => m.getPixelData().some(Boolean))).toBe(false);
  lockSegmentations
    .get(target.segmentationId)
    ?.segment(target.segmentIndex)
    ?.unlock();
  history.clear();
  fill();
  expect(hasPaint(10)).toBe(true);
  expect(hasPaint(20)).toBe(false);
  expect(hasPaint(3)).toBe(false);
  expect(hasPaint(1)).toBe(false);
  left.setViewState({ dimensionGroupNumber: 20 });
  expect(history.undo()).toBe(true);
  expect(hasPaint(10)).toBe(false);
  expect(history.canUndo).toBe(false);
  expect(history.redo()).toBe(true);
  expect(hasPaint(10)).toBe(true);
  expect(hasPaint(20)).toBe(false);
});

test('measurement undo navigates without committing or dismissing the other phase preview', async () => {
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      activeSegmentIndex: 1,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const { DefaultHistoryMemo: history } = utilities.HistoryMemo;
  history.clear();
  const view = context.forViewport(left);
  const hasInk = (index: number) => masks[index].getPixelData().some(Boolean);
  ctx.toolGroup.setToolConfiguration(BrushTool.toolName, {
    preview: { enabled: true },
  });
  await expect
    .poll(() => left.getActors().filter((a) => a.representationUID).length)
    .toBe(1);
  view.scope.configure({ annotation: { displaySet: 'same' } });
  const record = LengthTool.hydrate(left, [
    [28, 32, 2],
    [33, 32, 2],
  ]);
  left.setViewState({ dimensionGroupNumber: 20 });
  await renderAndWait(left.element, left);
  mouseDrag(left.element, [80, 110], [130, 110], { steps: 5 });
  await expect.poll(() => !!segmentation.getPreview(left)).toBe(true);
  expect(record.metadata.referencedImageId).toBe(study.imageIds[47]);
  expect(
    left.isReferenceViewable(
      { ...record.metadata, referencedImageId: study.imageIds[97] },
      { withNavigation: true, withOrientation: true }
    )
  ).toBe(false);
  expect(record.metadata.dimensionGroupNumber).toBe(10);
  expect(left.isReferenceViewable(record.metadata)).toBe(false);
  expect(
    left.isReferenceViewable(record.metadata, {
      withNavigation: true,
      withOrientation: true,
    })
  ).toBe(true);
  expect(
    annotation.state.removeAnnotation(record.annotationUID, {
      viewport: left,
      recordHistory: true,
    })
  ).toBe(true);
  const reasons: string[] = [];
  const onRefuse = (event: CustomEvent) => reasons.push(event.detail.reason);
  eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, onRefuse);
  try {
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe(true);
    expect(reasons).toEqual([]);
    expect(hasInk(97)).toBe(false);
    expect(segmentation.getPreview(left)).toBeUndefined();
    expect(segmentation.getPreview(right)).toBeDefined();
    expect(segmentation.getPreview(right).reject()).toBe(true);
    expect(annotation.state.getAnnotation(record.annotationUID)).toBe(record);
    expect(left.getViewReference().dimensionGroupNumber).toBe(10);
    expect(right.getViewReference().dimensionGroupNumber).toBe(20);
  } finally {
    eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, onRefuse);
  }
});

test('two previews on one segmentation keep distinct matching panes, undo and handles', async () => {
  const { left, right } = await pair();
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: target.segmentationId,
      segments: { 1: {} },
      activeSegmentIndex: 1,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.clear();
  const show = (viewport) =>
    segmentation.editSegmentMask(target, ({ mask }) => mask.fill(1), {
      viewport,
      preview: true,
    });
  expect(await show(left)).toBe(true);
  const ten = segmentation.getPreview(left);
  expect(ten).toBeDefined();
  expect(segmentation.getPreview(right)).toBeUndefined();
  expect(await show(right)).toBe(true);
  const twenty = segmentation.getPreview(right);
  expect(twenty).toBeDefined();
  left.setViewState({ dimensionGroupNumber: 20 });
  expect(ten.accept()).toBe(false);
  expect(ten.reject()).toBe(false);
  right.setViewState({ dimensionGroupNumber: 10 });
  expect(twenty.accept()).toBe(false);
  expect(segmentation.getPreview(right).accept()).toBe(true);
  expect(masks[47].getPixelData().every((v) => v === 1)).toBe(true);
  expect(masks[97].getPixelData().some(Boolean)).toBe(false);
  expect(segmentation.getPreview(left)).toBeDefined();
  expect(history.undo()).toBe(true);
  expect(masks[47].getPixelData().some(Boolean)).toBe(false);
  expect(segmentation.getPreview(left)).toBeDefined();
  expect(segmentation.getPreview(right).reject()).toBe(true);
  expect(history.canRedo).toBe(false);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(right)).toBeDefined();
  expect(segmentation.getPreview(left)).toBeDefined();
  expect(history.redo()).toBe(true);
  expect(masks[47].getPixelData().some(Boolean)).toBe(false);
  expect(segmentation.getPreview(right)).toBeUndefined();
  expect(segmentation.getPreview(left).reject()).toBe(true);
  expect(masks[97].getPixelData().some(Boolean)).toBe(false);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(left)).toBeDefined();
  expect(segmentation.getPreview(right)).toBeUndefined();
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(right)).toBeDefined();
  expect(segmentation.getPreview(right).accept()).toBe(true);
  expect(masks[47].getPixelData().every((v) => v === 1)).toBe(true);
  expect(masks[97].getPixelData().some(Boolean)).toBe(false);
}, 20000);

test('a tool switch and a phase change preserve the pending mask until explicit acceptance on a peer', async () => {
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      activeSegmentIndex: 1,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const { DefaultHistoryMemo: history } = utilities.HistoryMemo;
  history.clear();
  const hasInk = (index: number) => masks[index].getPixelData().some(Boolean);
  ctx.toolGroup.setToolConfiguration(BrushTool.toolName, {
    preview: { enabled: true },
  });
  await expect
    .poll(() => left.getActors().filter((a) => a.representationUID).length)
    .toBe(1);
  mouseDrag(left.element, [80, 110], [130, 110], { steps: 5 });
  await expect.poll(() => !!segmentation.getPreview(left)).toBe(true);
  ctx.toolGroup.setToolPassive(BrushTool.toolName);
  expect(!!segmentation.getPreview(left)).toBe(true);
  expect(hasInk(47)).toBe(false);
  expect(hasInk(97)).toBe(false);
  left.setViewState({ dimensionGroupNumber: 20 });
  await expect.poll(() => !!segmentation.getPreview(left)).toBe(false);
  expect(hasInk(47)).toBe(false);
  expect(hasInk(97)).toBe(false);
  right.setViewState({ dimensionGroupNumber: 10 });
  await expect.poll(() => segmentation.getPreview(right)).toBeDefined();
  expect(segmentation.getPreview(right).accept()).toBe(true);
  expect(hasInk(47)).toBe(true);
  expect(hasInk(97)).toBe(false);
  expect(history.undo()).toBe(true);
  expect(hasInk(47)).toBe(false);
  expect(segmentation.getPreview(right)).toBeDefined();
  expect(segmentation.getPreview(left)).toBeUndefined();
  expect(left.getViewReference().dimensionGroupNumber).toBe(20);
  expect(right.getViewReference().dimensionGroupNumber).toBe(10);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(right)).toBeUndefined();
  expect(history.canUndo).toBe(false);
});

test('moves all phases when a stroke overlaps, and never drops a later edit on the other phase', async () => {
  const { left, right } = await pair();
  const { segmentationId } = target;
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(study.imageIds);
  const first = masks[47].voxelManager;
  const second = masks[97].voxelManager;
  for (let j = 20; j < 44; j++)
    for (let i = 29; i < 37; i++) first.setAtIndex(j * 64 + i, 1);
  first.setAtIndex(54, 2);
  second.setAtIndex(55, 2);
  const initial = new Uint8Array(masks[47].getPixelData());
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      activeSegmentIndex: 2,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map((m) => m.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  for (const pane of [left, right]) {
    context
      .forViewport(pane)
      .configure({ activeSegmentationId: target.segmentationId });
  }
  const map = () =>
    segmentation.state.getSegmentation(segmentationId).representationData
      .Labelmap;
  const storage = () => map().segmentBindings[2].labelmapId;
  const primary = storage();
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.clear();
  for (const pane of [left, right]) {
    await expect
      .poll(() => pane.getActors().filter((a) => a.representationUID).length)
      .toBe(1);
  }
  const previous = getConfig();
  try {
    setConfig({
      ...previous,
      segmentation: { ...previous.segmentation, overwriteMode: 'none' },
    });
    mouseDrag(left.element, [75, 110], [126, 110], { steps: 8 });
    await expect.poll(storage).not.toBe(primary);
    const layerId = storage();
    const layer = map().labelmaps[layerId];
    const moved = cache.getImage(layer.imageIds[97]).voxelManager;
    const painted = new Uint8Array(
      cache.getImage(layer.imageIds[47]).getPixelData()
    );
    expect(painted.filter(Boolean).length).toBeGreaterThan(2);
    expect(first.getAtIndex(54)).toBe(0);
    expect(second.getAtIndex(55)).toBe(0);
    expect(moved.getAtIndex(55)).toBe(1);
    expect(history.undo()).toBe(true);
    expect(storage()).toBe(primary);
    expect(first.getAtIndex(54)).toBe(2);
    expect(second.getAtIndex(55)).toBe(2);
    expect(
      masks[47].getPixelData().every((value, index) => value === initial[index])
    ).toBe(true);
    expect(history.redo()).toBe(true);
    expect(storage()).toBe(layerId);
    expect(moved.getAtIndex(55)).toBe(1);
    expect(
      cache
        .getImage(layer.imageIds[47])
        .getPixelData()
        .every((value, index) => value === painted[index])
    ).toBe(true);
    moved.setAtIndex(56, 1);
    expect(history.undo()).toBe(false);
    expect(storage()).toBe(layerId);
    expect(moved.getAtIndex(56)).toBe(1);
  } finally {
    setConfig(previous);
  }
});

test.each(
  [
    RectangleROIThresholdTool,
    RectangleROIStartEndThresholdTool,
    CircleROIStartEndThresholdTool,
  ].map((Tool) => [Tool.toolName, Tool] as const)
)(
  'saves and reopens a %s without its original pane',
  async (toolName, Tool) => {
    const { left, right } = await pair();
    const group = ctx.toolGroup;
    addTool(Tool);
    group.addViewport(right.id, right.renderingEngineId);
    group.addTool(toolName, { numSlicesToPropagate: 0, throttleTimeout: 5 });
    group.setToolPassive(BrushTool.toolName);
    group.setToolActive(toolName, { bindings: [{ mouseButton: 1 }] });
    await renderAndWait(left.element, left);
    // Keep the region in the uniform part of the phantom, away from the hot spot.
    mouseDrag(left.element, [152, 110], [166, 125], { steps: 4 });
    const [record] = annotation.state.getAnnotations({ toolName });
    expect(record).toBeDefined();
    expect('enabledElement' in record.metadata).toBe(false);
    expect(record.metadata.displaySetId).toBe(study.displaySetId);
    expect(record.metadata.dimensionGroupNumber).toBe(10);
    expect(record.metadata.referencedImageId).toBe(study.imageIds[47]);
    const target = { annotationUID: record.annotationUID };
    const view = context.forViewport(right);
    expect(view.inspect(target)?.eligible).toBe(false);
    const saved = JSON.parse(
      JSON.stringify(annotation.state.save({ toolName }))
    );
    ctx.renderingEngine.disableElement(left.id);
    expect(annotation.state.restore(saved)).toBe(true);
    right.setViewState({ dimensionGroupNumber: 10 });
    await renderAndWait(right.element, right);
    expect(view.inspect(target)?.eligible).toBe(true);
    if (toolName === RectangleROIThresholdTool.toolName) return;
    const current = annotation.state.getAnnotation(target.annotationUID);
    expect(current).not.toBe(record);
    const stats = () =>
      current.data.cachedStats as unknown as {
        projectionPointsImageIds: string[];
        statistics: { mean: number };
      };
    const before = [...stats().projectionPointsImageIds];
    expect(
      annotation.state.setSliceRange(
        target.annotationUID,
        { start: 1, end: 3 },
        { viewport: right }
      )
    ).toBe(true);
    // An immediate RT export must see the edit, even before the next render.
    const projectionIds = study.imageIds.slice(46, 49);
    expect(stats().projectionPointsImageIds).toEqual(projectionIds);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect(stats().projectionPointsImageIds).toEqual(before);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
    expect(stats().projectionPointsImageIds).toEqual(projectionIds);
    right.render();
    await expect
      .poll(() => stats().projectionPointsImageIds)
      .toEqual(projectionIds);
    await expect.poll(() => stats().statistics.mean).toBeCloseTo(70);
    expect(study.volume.dimensionGroupNumber).toBe(1);
  },
  15000
);

function pressPane(
  pane: PlanarViewport | VolumeViewport3D,
  options: PointerEventInit = {}
) {
  pane.canvas.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse',
      buttons: 1,
      ...options,
    })
  );
}

test('a pointer pauses only the clip that moves that pane, before a host consumes the press', async () => {
  const { left, right } = await pair(true);
  const cine = toolUtilities.cine;
  const paused: string[] = [];
  for (const pane of [left, right]) {
    pane.element.addEventListener(cine.Events.CLIP_STOPPED, () =>
      paused.push(pane.id)
    );
    pane.element.addEventListener('pointerdown', (event) =>
      event.stopPropagation()
    );
    cine.playClip(pane.element, { framesPerSecond: 1 });
  }
  try {
    pressPane(left);
    pressPane(left);
    expect(paused).toEqual([left.id]);
    expect(cine.getToolState(left.element).intervalId).toBeUndefined();
    expect(cine.getToolState(right.element).intervalId).toBeDefined();
    pressPane(right, { pointerType: 'touch' });
    expect(paused).toEqual([left.id, right.id]);
  } finally {
    cine.stopClip(left.element);
    cine.stopClip(right.element);
  }
});

test('a following pane pauses the shared cine and an independently pinned pane leaves it running', async () => {
  const { left, right } = await pair();
  const cine = toolUtilities.cine;
  left.setViewState({ dimensionGroupNumber: undefined });
  cine.playClip(left.element, { framesPerSecond: 1 });
  try {
    pressPane(right);
    expect(cine.getToolState(left.element).intervalId).toBeDefined();
    right.setViewState({ dimensionGroupNumber: undefined });
    pressPane(right);
    expect(cine.getToolState(left.element).intervalId).toBeUndefined();
  } finally {
    cine.stopClip(left.element);
  }
});

test.each(['axial:read', 'axial'])(
  'isolates SVG drawings and cyclic links across engines with a second pane named %s',
  async (viewportId) => {
    ctx = await setupTools({
      tools: [ProbeTool],
      activeTool: ProbeTool.toolName,
      viewport: {
        viewportId: 'axial:read',
        renderingEngineId: 'study',
        width: 220,
        height: 220,
      },
    });
    const left = ctx.viewport;
    const other = new RenderingEngine('read:study');
    const sync = synchronizers.createImageSliceSynchronizer('cycle');
    try {
      second = document.createElement('div');
      second.style.cssText = 'width:220px;height:220px';
      document.body.appendChild(second);
      other.enableElement({
        viewportId,
        type: Core.ViewportType.PLANAR,
        element: second,
      });
      const right = other.getViewport<PlanarViewport>(viewportId);
      await right.setDisplaySets(...left.getDisplaySets());
      ctx.toolGroup.addViewport(right.id, other.id);
      expect(ctx.toolGroup.getViewportsInfo()).toHaveLength(2);
      if (right.id === left.id) {
        expect(getEnabledElementByViewportId(left.id)).toBeUndefined();
        expect(
          ToolGroupManager.getToolGroupForViewport(left.id)
        ).toBeUndefined();
      }
      await renderAndWait(second, right);
      const probe = ProbeTool.hydrate(left, [left.canvasToWorld([110, 110])]);
      const target = { annotationUID: probe.annotationUID };
      const circles = () =>
        [left, right].map(
          (pane) => pane.element.querySelectorAll('svg circle').length
        );
      await expect.poll(circles).toEqual([1, 1]);
      annotation
        .get(target.annotationUID)
        .display.forViewport(right)
        .setVisible(false);
      await expect.poll(circles).toEqual([1, 0]);
      const layers = [left, right].map(
        (pane) => pane.element.querySelector('svg.svg-layer').id
      );
      expect(new Set(layers).size).toBe(2);
      for (const pane of [left, right]) {
        sync.add({
          viewportId: pane.id,
          renderingEngineId: pane.renderingEngineId,
        });
      }
      const cine = toolUtilities.cine;
      cine.playClip(left.element, { framesPerSecond: 1 });
      try {
        pressPane(right);
        expect(cine.getToolState(left.element).intervalId).toBeUndefined();
      } finally {
        cine.stopClip(left.element);
      }
      other.disableElement(right.id);
      annotation
        .get(target.annotationUID)
        .display.forViewport(left)
        .setVisible(false);
      await expect.poll(circles).toEqual([0, 0]);
    } finally {
      SynchronizerManager.destroySynchronizer(sync.id);
      other.destroy();
    }
  }
);

test('slice synchronization propagates a pause upstream, leaving appearance synchronization alone', async () => {
  const { left, right } = await pair();
  const cine = toolUtilities.cine;
  const position = synchronizers.createImageSliceSynchronizer('slice-pause');
  const zoom = synchronizers.createZoomPanSynchronizer('zoom-only');
  const info = (pane: typeof left | typeof right) => ({
    viewportId: pane.id,
    renderingEngineId: pane.renderingEngineId,
  });
  for (const sync of [position, zoom]) {
    sync.addSource(info(left));
    sync.addTarget(info(right));
  }
  try {
    cine.playClip(left.element, {
      framesPerSecond: 1,
      dynamicCineEnabled: false,
    });
    position.setEnabled(false);
    pressPane(right);
    expect(cine.getToolState(left.element).intervalId).toBeDefined();
    position.setEnabled(true);
    pressPane(right);
    expect(cine.getToolState(left.element).intervalId).toBeUndefined();
  } finally {
    cine.stopClip(left.element);
    SynchronizerManager.destroySynchronizer(position.id);
    SynchronizerManager.destroySynchronizer(zoom.id);
  }
});

test('pan, zoom and window level bindings leave playback running', async () => {
  const { left } = await pair();
  const cine = toolUtilities.cine;
  const group = ToolGroupManager.getToolGroup(ctx.toolGroupId);
  for (const [i, Tool] of [PanTool, ZoomTool, WindowLevelTool].entries()) {
    addTool(Tool);
    group.addTool(Tool.toolName);
    group.setToolActive(Tool.toolName, {
      bindings: [{ mouseButton: [2, 4, 8][i] }],
    });
  }
  cine.playClip(left.element, { framesPerSecond: 1 });
  try {
    for (const buttons of [2, 4, 8]) {
      pressPane(left, { buttons });
      expect(cine.getToolState(left.element).intervalId).toBeDefined();
    }
    pressPane(left, { buttons: 2, ctrlKey: true });
    expect(cine.getToolState(left.element).intervalId).toBeUndefined();
  } finally {
    cine.stopClip(left.element);
  }
});

test('cine advances the selected phase of one pane without changing the MIP or the volume', async () => {
  const { left, right } = await pair(true);
  const shared = study.volume.dimensionGroupNumber;
  try {
    toolUtilities.cine.playClip(left.element, { framesPerSecond: 4 });
    await expect
      .poll(() => left.getViewReference().dimensionGroupNumber)
      .toBeGreaterThan(10);
  } finally {
    toolUtilities.cine.stopClip(left.element);
  }
  expect(right.getViewReference().dimensionGroupNumber).toBe(20);
  expect(study.volume.dimensionGroupNumber).toBe(shared);
});

test('reports a 3D point in volume order while sampling a reversed stack in image space', async () => {
  ctx = await setupTools({
    tools: [ProbeTool],
    viewport: { skipDisplaySets: true, stack: { sliceCount: 19 } },
  });
  const { viewport, displaySetId, renderingEngine } = ctx;
  const imageIds = [...ctx.imageIds].reverse();
  displaySetRegistry.add(displaySetId, { imageIds });
  await viewport.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 13 },
  });
  await renderAndWait(viewport.element, viewport);
  expect(viewport.getCurrentImageId()).toBe(imageIds[13]);
  const point = [12, 22, 5];
  const key = viewport.getViewReferenceId();
  const sample = (referencedImageId?: string) =>
    new ProbeTool()._calculateCachedStats(
      {
        annotationUID: 'point',
        metadata: { toolName: 'Probe', referencedImageId },
        data: { handles: { points: [point] }, cachedStats: { [key]: {} } },
      },
      renderingEngine,
      { viewport, renderingEngineId: viewport.renderingEngineId }
    )[key];
  expect(sample().index).toEqual([12, 22, 5]);
  expect(sample().value).toBe(
    viewport.getImageData().voxelManager.getAtIJK(12, 22, 0)
  );
  expect(sample(imageIds[13]).index).toEqual([12, 22, 13]);
  expect(viewport.getImageIds()).toEqual(imageIds);
});

describe('shared dynamic volume', () => {
  test('rejects an invalid 3D group before changing the phase or camera', async () => {
    const { left } = await pair(true);
    const right = ctx.renderingEngine.getViewport<VolumeViewport3D>('second');
    study.volume.dimensionGroupNumber = 5;
    const before = right.getViewState();
    const pixel = () => right.getImageData().voxelManager.getAtIJK(32, 32, 2);
    const events: string[] = [];
    const record = (e: Event) => events.push(e.type);
    const names = [
      Core.Events.CAMERA_MODIFIED,
      Core.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
    ];
    for (const name of names) right.element.addEventListener(name, record);
    try {
      for (const dimensionGroupNumber of [0, 21, 2.5, NaN, Infinity]) {
        expect(() =>
          right.setViewState({
            dimensionGroupNumber,
            parallelScale: before.parallelScale * 2,
          })
        ).toThrow(RangeError);
      }
      expect(right.getViewState()).toEqual(before);
      expect(right.getViewReference().dimensionGroupNumber).toBe(20);
      expect(pixel()).toBe(140);
      expect(left.getViewReference().dimensionGroupNumber).toBe(10);
      expect(study.volume.dimensionGroupNumber).toBe(5);
      expect(events).toEqual([]);
    } finally {
      for (const name of names) right.element.removeEventListener(name, record);
    }
    right.setViewReference({ dimensionGroupNumber: 21 });
    expect(right.getViewReference().dimensionGroupNumber).toBe(20);
    right.setViewState({ dimensionGroupNumber: undefined });
    expect(right.getViewReference().dimensionGroupNumber).toBe(5);
    expect(pixel()).toBe(35);
  });

  test.each([false, true])(
    'pins actual image data and pixels to 10 and 20 (MIP = %s)',
    async (threeD) => {
      const { left, right } = await pair(threeD);
      const pixel = (v: typeof right) =>
        v.getImageData()?.voxelManager?.getAtIJK(32, 32, 2);
      expect(left.getViewReference().dimensionGroupNumber).toBe(10);
      expect(right.getViewReference().dimensionGroupNumber).toBe(20);
      expect(left.getCurrentImageId()).toContain(':10:');
      expect(pixel(left)).toBe(70);
      expect(pixel(right)).toBe(140);
      await expect.poll(() => intensity(left)).toBeGreaterThan(0);
      const initial = intensity(right);
      right.setViewState({ dimensionGroupNumber: 10 });
      await renderAndWait(right.element, right);
      expect(pixel(right)).toBe(70);
      await expect.poll(() => intensity(right)).toBeLessThan(initial);
      right.setViewReference({
        ...right.getViewReference(),
        dimensionGroupNumber: 20,
      });
      study.volume.dimensionGroupNumber = 5;
      expect(pixel(left)).toBe(70);
      expect(pixel(right)).toBe(140);
      right.setViewState({ dimensionGroupNumber: undefined });
      expect(pixel(right)).toBe(35);
      expect(right.getViewReference().dimensionGroupNumber).toBe(5);
      expect(pixel(left)).toBe(70);
    }
  );

  test('a loupe follows the source pane group across playback without changing the shared volume', async () => {
    const { left, right } = await pair();
    const glass = right as PlanarViewport;
    const original = study.volume.dimensionGroupNumber;
    expect(await mountLoupeSource(left, glass)).toBe(true);
    syncLoupeWithSource(left, glass, left.canvasToWorld([100, 100]), 0.5);
    expect(glass.getViewReference().dimensionGroupNumber).toBe(10);
    left.setViewState({ dimensionGroupNumber: 12 });
    await expect
      .poll(() => glass.getViewReference().dimensionGroupNumber)
      .toBe(12);
    expect(study.volume.dimensionGroupNumber).toBe(original);
  });

  test('hydrates in the pane that drew it and returns only a committed record', async () => {
    const { left, right } = await pair();
    const a = context.forViewport(left),
      b = context.forViewport(right);
    a.configure({
      collections: { A: 'edit', B: 'view', default: 'edit' },
      drawTo: 'A',
    });
    b.configure({ collections: { A: 'view', default: 'edit' } });
    const measurement = LengthTool.hydrate(left, [
      [28, 32, 2],
      [33, 32, 2],
    ]);
    expect(measurement).toBeDefined();
    expect(measurement.collectionId).toBe('A');
    expect(measurement.metadata.dimensionGroupNumber).toBe(10);
    expect(measurement.metadata.displaySetId).toBe(
      left.getViewReference().displaySetId
    );
    const target = { annotationUID: measurement.annotationUID };
    expect(a.inspect(target)?.eligible).toBe(true);
    expect(b.inspect(target)?.reason).toBe('scope');
    expect(
      LabelTool.hydrate(left, [30, 32, 2], 'other', { collectionId: 'B' })
    ).toBeUndefined();
    const point = ProbeTool.hydrate(
      { viewportId: right.id, renderingEngineId: right.renderingEngineId },
      [[30, 32, 2]],
      { readOnly: true }
    );
    expect(point.metadata.dimensionGroupNumber).toBe(20);
    expect(b.check('edit', { annotationUID: point.annotationUID })).toEqual({
      allowed: false,
      reason: 'readOnly',
    });
    expect(annotation.state.getAllAnnotations()).toHaveLength(2);
  });
  test('samples both groups on the actual Probe and never looks up the first viewport by volume alone', async () => {
    const { left, right } = await pair();
    const targets = [left.getViewReferenceId(), right.getViewReferenceId()];
    expect(targets.map(utilities.getTargetDimensionGroup)).toEqual([10, 20]);
    const tool = new ProbeTool();
    const annotation = {
      annotationUID: 'point',
      metadata: { toolName: 'Probe', ...left.getViewReference() },
      data: {
        handles: { points: [[32, 32, 2]] },
        cachedStats: Object.fromEntries(targets.map((key) => [key, {}])),
      },
    };
    const sample = () =>
      tool._calculateCachedStats(annotation, ctx.renderingEngine, {
        viewport: left,
        renderingEngineId: left.renderingEngineId,
      });
    const stats = sample();
    expect(targets.map((key) => stats[key]?.value)).toEqual([70, 140]);
    right.setViewState({ dimensionGroupNumber: 10 });
    await renderAndWait(right.element, right);
    sample();
    expect(targets.map((key) => stats[key]?.value)).toEqual([70, 140]);
  });

  test.each([false, true])(
    'edits a labelmap by trace with no Contour data or extra undo step (autoFill = %s)',
    async (autoFill) => {
      const { left, right } = await pair(false, true);
      ctx.toolGroup.setToolConfiguration(LabelMapEditWithContourTool.toolName, {
        autoFill,
      });
      const masks = imageLoader.createAndCacheDerivedLabelmapImages(
        study.imageIds
      );
      const hasPaint = (group: number) =>
        masks
          .slice((group - 1) * 5, group * 5)
          .some((frame) => frame.getPixelData().some(Boolean));
      const mask = () =>
        segmentation.state.getSegmentation(target.segmentationId);
      segmentation.addSegmentations([
        {
          segmentationId: target.segmentationId,
          representation: {
            type: Enums.SegmentationRepresentations.Labelmap,
            data: {
              imageIds: masks.map((m) => m.imageId),
              referencedImageIds: study.imageIds,
            },
          },
        },
      ]);
      for (const pane of [left, right]) {
        context
          .forViewport(pane)
          .configure({ activeSegmentationId: target.segmentationId });
      }
      await expect
        .poll(() => left.getActors().filter((a) => a.representationUID).length)
        .toBe(1);
      const history = utilities.HistoryMemo.DefaultHistoryMemo;
      history.clear();
      const trace = () =>
        mouseDragPath(left.element, [
          [66, 70],
          [95, 70],
          [135, 70],
          [158, 70],
          [158, 112],
          [158, 153],
          [105, 153],
          [66, 153],
          [66, 111],
          [66, 70],
        ]);
      trace();
      expect(mask().representationData.Contour).toBeUndefined();
      if (!autoFill) {
        expect(hasPaint(10)).toBe(false);
        expect(history.canUndo).toBe(false);
        // The unfinished fill is a tool guide, excluded from exports.
        expect(annotation.state.getAllAnnotations()).toHaveLength(0);
        expect(BrushTool.viewportContoursToLabelmap(right)).toBe(false);
        expect(BrushTool.viewportContoursToLabelmap(left)).toBe(true);
      }
      await expect.poll(() => hasPaint(10)).toBe(true);
      expect(hasPaint(20)).toBe(false);
      expect(mask().representationData.Contour).toBeUndefined();
      expect(annotation.state.getAllAnnotations()).toHaveLength(0);
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
      expect(hasPaint(10)).toBe(false);
      expect(!!segmentation.getPreview(left)).toBe(false);
      expect(history.redo()).toBe(true);
      expect(hasPaint(10)).toBe(true);
    }
  );

  test('counts committed voxels and samples intensities from each pane independently', async () => {
    const { left, right } = await pair();
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(
      study.imageIds
    );
    for (const group of [10, 20]) {
      const frame = masks[(group - 1) * 5 + 2];
      for (let i = 0; i < group; i++)
        frame.voxelManager.setAtIndex(36 * 64 + 20 + i, 1);
      frame.voxelManager.setAtIndex(36 * 64 + 43, 255);
    }
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        segments: { 1: {}, 7: {}, 255: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: study.imageIds,
          },
        },
      },
    ]);
    study.volume.dimensionGroupNumber = 3;
    const sample = (viewport: typeof left | typeof right, segmentIndices = 1) =>
      toolUtilities.segmentation.getStatistics({
        segmentationId: target.segmentationId,
        segmentIndices,
        viewport,
      });
    const [first, second, high] = await Promise.all([
      sample(left),
      sample(right),
      sample(right, 255),
    ]);
    expect(first).toMatchObject({ count: { value: 10 }, mean: { value: 70 } });
    expect(second).toMatchObject({
      count: { value: 20 },
      mean: { value: 140 },
    });
    expect(high).toMatchObject({ count: { value: 1 }, mean: { value: 140 } });
    // The live segment reads the same group as the utility.
    const segment = segmentation.get(target.segmentationId)?.segment(1);
    expect(await segment?.computeStatistics({ viewport: left })).toEqual(first);
    expect(await segment?.computeStatistics({ viewport: right })).toEqual(
      second
    );
    // Segment 7 has no voxels.
    const empty = segmentation.get(target.segmentationId)?.segment(7);
    expect(await empty?.computeStatistics({ viewport: left })).toEqual(
      await sample(left, 7)
    );
    const metabolic = (viewport: typeof left | typeof right) =>
      toolUtilities.segmentation.computeMetabolicStats({
        segmentationIds: [target.segmentationId],
        segmentIndex: 1,
        viewport,
      });
    const [ten, twenty] = await Promise.all([
      metabolic(left),
      metabolic(right),
    ]);
    expect(ten.tmtv).toBeCloseTo(0.01, 12);
    expect(ten.tlg).toBeCloseTo(0.7, 12);
    expect(twenty.tmtv).toBeCloseTo(0.02, 12);
    expect(twenty.tlg).toBeCloseTo(2.8, 12);
    expect(study.volume.dimensionGroupNumber).toBe(3);
  });

  test('samples sparse shared masks on the matching plane of the shown group', async () => {
    const { right } = await pair();
    const refs = study.imageIds.slice(1, 3);
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(refs);
    for (const m of masks) m.voxelManager.setAtIndex(36 * 64 + 20, 1);
    // Nonuniform across z so an accidental offset of one slice is visible.
    cache
      .getImage(study.imageIds[96])
      .voxelManager.setAtIndex(36 * 64 + 20, 117);
    cache
      .getImage(study.imageIds[97])
      .voxelManager.setAtIndex(36 * 64 + 20, 179);
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        segments: { 1: {} },
        source: { displaySetId: study.displaySetId },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: refs,
          },
        },
      },
    ]);
    study.volume.dimensionGroupNumber = 3;
    const result = await toolUtilities.segmentation.getStatistics({
      segmentationId: target.segmentationId,
      segmentIndices: 1,
      viewport: right,
    });
    expect(result).toMatchObject({ mean: { value: 148 }, count: { value: 2 } });
    expect(study.volume.dimensionGroupNumber).toBe(3);
  });

  test('refuses to pool the uptake of unrelated sources with identical grids', async () => {
    const { left } = await pair();
    const other = createStudy();
    try {
      const segmentationIds = [study, other].map(
        ({ displaySetId, volume, imageIds }, i) => {
          const segmentationId = 'mask' + i;
          const refs = imageIds.slice(0, 5);
          const masks = imageLoader.createAndCacheDerivedLabelmapImages(refs);
          masks[2].voxelManager.setAtIndex(36 * 64 + 20 + i, 1);
          segmentation.addSegmentations([
            {
              segmentationId,
              segments: { 1: {} },
              source: { displaySetId },
              representation: {
                type: Enums.SegmentationRepresentations.Labelmap,
                data: {
                  imageIds: masks.map((m) => m.imageId),
                  referencedImageIds: refs,
                  referencedVolumeId: volume.volumeId,
                },
              },
            },
          ]);
          return segmentationId;
        }
      );
      await expect(
        toolUtilities.segmentation.computeMetabolicStats({
          segmentationIds,
          segmentIndex: 1,
          viewport: left,
        })
      ).rejects.toThrow(/same source/);
    } finally {
      other.dispose();
    }
  });

  test('samples one shared mask against each pane’s own intensity data', async () => {
    const { left, right } = await pair();
    // This is how OHIF creates one mask for all time points. The original
    // references describe geometry, while the pane chooses intensities.
    const refs = study.imageIds.slice(0, 5);
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(refs);
    masks[2].voxelManager.setAtIndex(36 * 64 + 20, 1);
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        segments: { 1: {} },
        source: { displaySetId: study.displaySetId },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: refs,
          },
        },
      },
    ]);
    study.volume.dimensionGroupNumber = 3;
    for (const [viewport, value] of [
      [left, 70],
      [right, 140],
    ] as const) {
      const result = await toolUtilities.segmentation.getStatistics({
        segmentationId: target.segmentationId,
        segmentIndices: 1,
        viewport,
      });
      expect(result).toMatchObject({ mean: { value }, count: { value: 1 } });
      const metabolic = await toolUtilities.segmentation.computeMetabolicStats({
        segmentationIds: [target.segmentationId],
        segmentIndex: 1,
        viewport,
      });
      expect(metabolic.tlg).toBeCloseTo(value / 1000, 8);
    }
    expect(study.volume.dimensionGroupNumber).toBe(3);
  });

  function exportMetadata(imageIds: string[]) {
    const series = imageIds.map((_, z) => ({
      SeriesInstanceUID: '1.2.3',
      ReferencedInstanceSequence: Object.freeze([
        { ReferencedSOPInstanceUID: '2.3.' + z },
      ]),
    }));
    const provider = (type: string, id: string) => {
      const z = imageIds.indexOf(id);
      if (z < 0) return;
      if (type === Core.MetadataModules.REFERENCED_SERIES_REFERENCE)
        return series[z];
      if (type === Core.MetadataModules.SOP_COMMON)
        return { sopClassUID: '1.2.3.5', sopInstanceUID: '2.3.' + z };
      if (type === Core.MetadataModules.STUDY_DATA)
        return { StudyInstanceUID: '1', PatientID: 'P1' };
      if (type === 'ImageSopInstanceReference')
        return [{ ReferencedSOPInstanceUID: '2.3.' + z }];
    };
    return provider;
  }

  test('traces unevenly spaced mask images at their own positions, including a single edge pixel', async () => {
    ctx = await setupTools({
      tools: [BrushTool],
      activeTool: BrushTool.toolName,
      viewport: { skipDisplaySets: true },
    });
    const positions = [0, 2, 4, 6, 12];
    const refs = positions.map((z) => {
      const id = 'uneven:' + z;
      imageLoader.createAndCacheLocalImage(id, {
        scalarData: new Uint8Array(16 * 16),
        dimensions: [16, 16],
        spacing: [0.5, 1],
        origin: [10, -3, z],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        frameOfReferenceUID: 'uneven-frame',
      });
      return id;
    });
    const metadata = exportMetadata(refs);
    const provider = (type, id) =>
      type === 'generalSeriesModule' && refs.includes(id)
        ? { modality: 'CT', seriesInstanceUID: '1.2.3' }
        : metadata(type, id);
    metaData.addProvider(provider, 100000);
    try {
      const images = imageLoader.createAndCacheDerivedLabelmapImages(refs);
      images[1].voxelManager.setAtIndex(0, 3);
      for (const i of [0, 2, 3, 4]) {
        for (let y = 3; y < 8; y++)
          for (let x = 5; x < 10; x++)
            images[i].voxelManager.setAtIndex(y * 16 + x, 7);
      }
      const imageIds = images.map((m) => m.imageId);
      expect(utilities.isRegularVolumeGrid(imageIds)).toBe(false);
      const { segmentationId } = target;
      segmentation.addSegmentations([
        {
          segmentationId,
          segments: { 3: { label: 'Edge' }, 7: { label: 'Other' } },
          representation: {
            type: Enums.SegmentationRepresentations.Labelmap,
            data: { imageIds, referencedImageIds: refs },
          },
        },
      ]);
      const mask = segmentation.state.getSegmentation(segmentationId);
      const volumes = cache.getVolumes().length;
      const { generateRTSSFromLabelmap } = await import(
        '../../packages/adapters/src/adapters/Cornerstone3D/RTStruct/RTSS'
      );
      const result = await generateRTSSFromLabelmap(mask);
      expect(
        result.ROIContourSequence.map((roi) => roi.ReferencedROINumber)
      ).toEqual([3, 7]);
      const contours = result.ROIContourSequence.flatMap(
        (roi) => roi.ContourSequence
      );
      expect(contours).toHaveLength(5);
      const expected = [1, 0, 2, 3, 4];
      contours.forEach((contour, i) => {
        const index = expected[i];
        expect(contour.ContourImageSequence[0].ReferencedSOPInstanceUID).toBe(
          '2.3.' + index
        );
        expect(contour.ContourGeometricType).toBe('CLOSED_PLANAR');
        const points = contour.ContourData.map(Number);
        expect(points.length).toBeGreaterThanOrEqual(9);
        for (let k = 2; k < points.length; k += 3)
          expect(points[k]).toBe(positions[index]);
      });
      const edge = contours[0].ContourData.map(Number);
      expect(edge.filter((_, i) => i % 3 === 0)).toEqual(
        expect.arrayContaining([9.75, 10.25])
      );
      expect(edge.filter((_, i) => i % 3 === 1)).toEqual(
        expect.arrayContaining([-3.5, -2.5])
      );
      expect(images[1].voxelManager.getAtIndex(0)).toBe(3);
      expect(cache.getVolumes()).toHaveLength(volumes);

      // A display reconstruction uses one affine across the gap. Export
      // must still follow each original plane and its own SOP reference.
      const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
        'local:gap',
        refs
      );
      displaySetRegistry.add('uneven', {
        imageIds: refs,
        volumeId: volume.volumeId,
      });
      await ctx.viewport.setDisplaySets({
        displaySetId: 'uneven',
        options: { orientation: Core.OrientationAxis.SAGITTAL },
      });
      await renderAndWait(ctx.element, ctx.viewport);
      await expect.poll(() => ctx.viewport.getRenderPlan().length).toBe(2);
      const after = await generateRTSSFromLabelmap(mask, {
        viewport: ctx.viewport,
      });
      expect(after.ROIContourSequence).toEqual(result.ROIContourSequence);
    } finally {
      metaData.removeProvider(provider);
    }
  });

  test('exports only the requested phase of uneven masks and preserves overlapping labels', async () => {
    const { left, right } = await pair();
    // A partial series spanning groups 10 and 20, with a missing slice in each.
    const refs = [45, 46, 47, 49, 95, 96, 97, 99].map((i) => study.imageIds[i]);
    const makeLayer = (labelmapId: string, indices: number[]) => {
      const masks = imageLoader.createAndCacheDerivedLabelmapImages(refs);
      for (const index of indices)
        masks[index].voxelManager.setAtIndex(10 * 64 + 15, 1);
      return {
        labelmapId,
        storageKind: 'stack' as const,
        imageIds: masks.map((m) => m.imageId),
        referencedImageIds: refs,
      };
    };
    const { segmentationId } = target;
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 3: {}, 7: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            primaryLabelmapId: 'a',
            labelmaps: { a: makeLayer('a', [1, 7]), b: makeLayer('b', [1]) },
            segmentBindings: {
              3: { labelmapId: 'a', labelValue: 1 },
              7: { labelmapId: 'b', labelValue: 1 },
            },
          },
        },
      },
    ]);
    const mask = segmentation.state.getSegmentation(segmentationId);
    const collect = async (viewport) => {
      const sets = await toolUtilities.contours.generateContourSetsFromLabelmap(
        {
          segmentation: mask,
          viewport,
          segmentIndices: [7, 3],
        }
      );
      return sets.map((set) => [
        set.segmentIndex,
        ...set.sliceContours.map((slice) => slice.referencedImageId),
      ]);
    };
    study.volume.dimensionGroupNumber = 3;
    expect(await collect(left)).toEqual([
      [7, refs[1]],
      [3, refs[1]],
    ]);
    expect(await collect(right)).toEqual([[3, refs[7]]]);
    left.setViewState({ dimensionGroupNumber: 11 });
    expect(await collect(left)).toEqual([]);
    expect(study.volume.dimensionGroupNumber).toBe(3);
  });

  test('exports overlapping layers with the original segment IDs and the image of each contour', async () => {
    const { left, right } = await pair();
    const { segmentationId } = target;
    function layer(labelmapId: string, frames: number[]) {
      const masks = imageLoader.createAndCacheDerivedLabelmapImages(
        study.imageIds
      );
      for (const frame of frames) {
        for (let y = 22; y < 32; y++)
          for (let x = 20; x < 30; x++)
            masks[frame].voxelManager.setAtIndex(y * 64 + x, 1);
      }
      return {
        labelmapId,
        storageKind: 'stack' as const,
        imageIds: masks.map((m) => m.imageId),
        referencedImageIds: study.imageIds,
      };
    }
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: {
          1: {},
          3: { label: 'Third', color: [255, 20, 11] },
          7: { label: 'Seventh', color: [22, 12, 255] },
        },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            primaryLabelmapId: 'empty',
            labelmaps: {
              empty: layer('empty', []),
              a: layer('a', [46, 47]),
              b: layer('b', [47, 98]),
            },
            segmentBindings: {
              1: { labelmapId: 'empty', labelValue: 1 },
              3: { labelmapId: 'a', labelValue: 1 },
              7: { labelmapId: 'b', labelValue: 1 },
            },
          },
        },
      },
    ]);
    const provider = exportMetadata(study.imageIds);
    metaData.addProvider(provider, 100000);
    try {
      const { generateRTSSFromRepresentation } = await import(
        '../../packages/adapters/src/adapters/Cornerstone3D/RTStruct/RTSS'
      );
      const mask = segmentation.state.getSegmentation(segmentationId);
      study.volume.dimensionGroupNumber = 3;
      const emit = async (viewport) => {
        const dataset = await generateRTSSFromRepresentation(mask, {
          viewport,
        });
        return {
          references: dataset.ReferencedSeriesSequence.map((item) =>
            item.ReferencedInstanceSequence.map(
              (i) => i.ReferencedSOPInstanceUID
            )
          ),
          contours: dataset.ROIContourSequence.map((roi) => ({
            id: roi.ReferencedROINumber,
            color: roi.ROIDisplayColor,
            slices: roi.ContourSequence.map(
              (c) => c.ContourImageSequence[0].ReferencedSOPInstanceUID
            ),
          })),
          rois: dataset.StructureSetROISequence.map((roi) => [
            roi.ROINumber,
            roi.ROIName,
          ]),
          observations: dataset.RTROIObservationsSequence.map(
            (obs) => obs.ReferencedROINumber
          ),
        };
      };
      expect(await emit(left)).toEqual({
        references: [['2.3.46', '2.3.47']],
        contours: [
          { id: 3, color: [255, 20, 11], slices: ['2.3.46', '2.3.47'] },
          { id: 7, color: [22, 12, 255], slices: ['2.3.47'] },
        ],
        rois: [
          [3, 'Third'],
          [7, 'Seventh'],
        ],
        observations: [3, 7],
      });
      expect(await emit(right)).toEqual({
        references: [['2.3.98']],
        contours: [{ id: 7, color: [22, 12, 255], slices: ['2.3.98'] }],
        rois: [[7, 'Seventh']],
        observations: [7],
      });
      const { contourAndFindLargestBidirectional: measure } =
        toolUtilities.segmentation;
      expect(
        await measure(mask, { viewport: right, segmentIndex: 7 })
      ).toMatchObject({
        segmentIndex: 7,
        referencedImageId: study.imageIds[98],
      });
      expect(
        await measure(mask, { viewport: right, segmentIndex: 3 })
      ).toBeUndefined();
      expect(await measure(mask, { viewport: left })).toMatchObject({
        segmentIndex: 3,
        label: 'Third',
      });
      expect(study.volume.dimensionGroupNumber).toBe(3);
    } finally {
      metaData.removeProvider(provider);
    }
  });

  test('maps overlapping label values per group and counts a union once', async () => {
    const { left, right } = await pair();
    function layer(labelmapId: string, offset: number, count: number) {
      const masks = imageLoader.createAndCacheDerivedLabelmapImages(
        study.imageIds
      );
      const frame = masks[47]; // group 10, third slice
      for (let i = 0; i < count; i++)
        frame.voxelManager.setAtIndex(36 * 64 + offset + i, 1);
      return {
        labelmapId,
        storageKind: 'stack' as const,
        imageIds: masks.map((m) => m.imageId),
        referencedImageIds: study.imageIds,
      };
    }
    const segmentationId = target.segmentationId;
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 7: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            primaryLabelmapId: 'a',
            labelmaps: { a: layer('a', 20, 10), b: layer('b', 25, 7) },
            segmentBindings: {
              1: { labelmapId: 'a', labelValue: 1 },
              7: { labelmapId: 'b', labelValue: 1 },
            },
          },
        },
      },
    ]);
    const sample = { segmentationId, segmentIndices: [1, 7], viewport: left };
    const individual = await toolUtilities.segmentation.getStatistics({
      ...sample,
      mode: 'individual',
    });
    expect(individual).toMatchObject({
      1: { count: { value: 10 } },
      7: { count: { value: 7 } },
    });
    expect(
      await toolUtilities.segmentation.getStatistics(sample)
    ).toMatchObject({ count: { value: 12 }, mean: { value: 70 } });
    expect(
      toolUtilities.segmentation.getUniqueSegmentIndices(segmentationId, left)
    ).toEqual([1, 7]);
    expect(
      toolUtilities.segmentation.getUniqueSegmentIndices(segmentationId, right)
    ).toEqual([]);
    const stats = await toolUtilities.segmentation.computeMetabolicStats({
      segmentationIds: [segmentationId, segmentationId],
      segmentIndex: 7,
      viewport: left,
    });
    expect(stats).toMatchObject({ tmtv: 0.007, tlg: 0.49 });
  });

  test('calculates a combined bidirectional and keeps one measurement per group', async () => {
    const { left, right } = await pair();
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(
      study.imageIds
    );
    for (let y = 20; y < 31; y++)
      for (let x = 18; x < 44; x++) {
        masks[47].voxelManager.setAtIndex(y * 64 + x, x < 32 ? 1 : 2);
        if (x < 31) masks[97].voxelManager.setAtIndex(y * 64 + x, 1);
      }
    const segmentationId = target.segmentationId;
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 2: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: study.imageIds,
          },
        },
      },
    ]);
    const same = toolUtilities.captureRevision(target, left);
    const other = toolUtilities.captureRevision(target, right);
    right.setViewState({ dimensionGroupNumber: 12 });
    expect(same()).toBe(true);
    expect(other()).toBe(false);
    right.setViewState({ dimensionGroupNumber: 20 });
    const calculate = (viewport: typeof left, segmentIndices = [1]) =>
      toolUtilities.segmentation.getSegmentLargestBidirectional({
        viewport,
        segmentationId,
        segmentIndices,
        mode: 'collective',
      });
    const [a] = await calculate(left, [1, 2]);
    const [b] = await calculate(right as typeof left);
    expect(a.maxMajor).toBeGreaterThan(b.maxMajor + 5);
    const show = (pane: typeof left, measurement: typeof a) =>
      SegmentBidirectionalTool.hydrate(
        pane,
        [measurement.majorAxis, measurement.minorAxis],
        target
      );
    const first = show(left, a);
    expect(first.metadata.dimensionGroupNumber).toBe(10);
    expect(
      context.forViewport(left).inspect({ annotationUID: first.annotationUID })
        .visible
    ).toBe(true);
    const second = show(right as typeof left, b);
    expect(second.metadata.dimensionGroupNumber).toBe(20);
    expect(annotation.state.getAnnotation(first.annotationUID)).toBe(first);
    expect(
      context.forViewport(left).inspect({ annotationUID: second.annotationUID })
        .eligible
    ).toBe(false);
    lockAnnotations.get(first.annotationUID)?.lock();
    expect(show(left, a)).toBeUndefined();
    expect(annotation.state.getAnnotation(first.annotationUID)).toBe(first);
    expect(annotation.state.getAnnotation(second.annotationUID)).toBe(second);
    expect(display.list('annotation')).toHaveLength(2);
  });

  test('paints a specific group, then undoes with the pane and the shared volume elsewhere', async () => {
    const { left, right } = await pair();
    const masks = imageLoader.createAndCacheDerivedLabelmapImages(
      study.imageIds
    );
    const hasPaint = (group: number) =>
      masks
        .slice((group - 1) * 5, group * 5)
        .some((frame) => frame.getPixelData().some(Boolean));
    segmentation.addSegmentations([
      {
        segmentationId: target.segmentationId,
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: masks.map((m) => m.imageId),
            referencedImageIds: study.imageIds,
          },
        },
      },
    ]);
    for (const pane of [left, right]) {
      context
        .forViewport(pane)
        .configure({ activeSegmentationId: target.segmentationId });
    }
    for (const pane of [left, right]) {
      await expect
        .poll(() => pane.getActors().filter((a) => a.representationUID).length)
        .toBe(1);
    }
    expect(context.forViewport(left).check('paint', target)).toEqual({
      allowed: true,
    });
    mouseDrag(left.element, [95, 111], [130, 111], { steps: 3 });
    await expect.poll(() => hasPaint(10)).toBe(true);
    expect(hasPaint(20)).toBe(false);
    expect(hasPaint(1)).toBe(false);
    left.setViewState({ dimensionGroupNumber: 20 });
    study.volume.dimensionGroupNumber = 3;
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect(hasPaint(10)).toBe(false);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
    expect(hasPaint(10)).toBe(true);
    expect(hasPaint(3)).toBe(false);
    expect(hasPaint(20)).toBe(false);
  });
});
