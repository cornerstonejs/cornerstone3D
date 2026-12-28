import { afterEach, expect, test, vi } from 'vitest';
import {
  cache,
  Enums as CoreEnums,
  geometryLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { context, Enums, segmentation, unload } from '@cornerstonejs/tools';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import {
  clearLostContext,
  recordLostContext,
} from '../../packages/core/src/init';
import { getSurfaceActorEntry } from '../../packages/tools/src/stateManagement/segmentation/helpers/getSegmentationActor';
import { setupTools, renderAndWait, type ToolsContext } from './harness';

// A planar viewport draws a Surface representation as the lines where the
// surface crosses the slice on display, on the GPU and on the CPU: in the
// pixels of its canvas, in the colour of the segment, and following each
// scroll and change of orientation.

const id = 'surface-on-cpu';
const geometryId = 'surface-on-cpu-sphere';
const { Surface } = Enums.SegmentationRepresentations;
/** The fake stack: 64 x 64 pixels of 1 mm, slice i at z = i. */
const SLICES = 20;
const CENTER: Types.Point3 = [32, 32, 10];
const RADIUS = 6;
const SIZE = 256;
let contexts: ToolsContext[] = [];

afterEach(() => {
  if (segmentation.state.getSegmentation(id)) unload({ segmentationId: id });
  if (cache.getGeometry(geometryId)) cache.removeGeometryLoadObject(geometryId);
  contexts.forEach((ctx) => ctx.cleanup());
  contexts = [];
});

async function viewportOf(
  renderMode: 'canvasCpuSlice' | 'vtkCpuSlice' | 'canvasFrame' | 'vtkFrame'
) {
  const ctx = await setupTools({
    viewport: {
      renderMode,
      stack: { sliceCount: SLICES },
      width: SIZE,
      height: SIZE,
    },
  });
  contexts.push(ctx);
  return ctx;
}

/** A sphere segmentation, red, shown as a surface on each viewport. */
async function showSphere(viewports: PlanarViewport[]) {
  const sphere = vtkSphereSource.newInstance({
    center: CENTER,
    radius: RADIUS,
    phiResolution: 32,
    thetaResolution: 32,
  });
  sphere.update();
  const polyData = sphere.getOutputData();
  geometryLoader.createAndCacheGeometry(geometryId, {
    type: CoreEnums.GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      points: Array.from(polyData.getPoints().getData()),
      polys: Array.from(polyData.getPolys().getData()),
      segmentIndex: 1,
      frameOfReferenceUID: viewports[0].getFrameOfReferenceUID(),
    } as Types.SurfaceData,
  });
  segmentation.addSegmentations([
    {
      segmentationId: id,
      segments: { 1: { color: [255, 0, 0] } },
      representation: {
        type: Surface,
        data: { geometryIds: new Map([[1, geometryId]]) },
      },
    },
  ]);
  for (const viewport of viewports) {
    const view = segmentation.get(id).display.forViewport(viewport);
    view.setRepresentation(Surface);
  }
  await vi.waitFor(
    () =>
      viewports.forEach((viewport) =>
        expect(getSurfaceActorEntry(viewport.id, id, 1)).toBeDefined()
      ),
    { timeout: 6000 }
  );
}

/** Two animation frames: the GPU draws in the next one. */
const twoFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );

/** Shows an image index, and resolves when the viewport has drawn it by
 * itself: no render is asked for here. */
async function moveTo(ctx: ToolsContext, imageIdIndex: number) {
  await ctx.viewport.setImageIdIndex(imageIdIndex);
  await vi.waitFor(() =>
    expect(ctx.viewport.getCurrentImageIdIndex()).toBe(imageIdIndex)
  );
  await twoFrames();
}

/** The red pixels of the canvas that the viewport shows, as points in CSS
 * pixels of the canvas, the unit of `worldToCanvas`. The image of the fake
 * stack is grey. */
function redPixels(viewport: PlanarViewport): Types.Point2[] {
  const canvas = viewport.getCanvas();
  const scale = canvas.width / canvas.clientWidth;
  const { data, width, height } = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);
  const points: Types.Point2[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] > 100 && data[i] - Math.max(data[i + 1], data[i + 2]) > 60) {
        points.push([(x + 0.5) / scale, (y + 0.5) / scale]);
      }
    }
  }
  return points;
}

/** The distances of points of the canvas from the centre of the sphere, in
 * mm of the slice. */
function radiiOf(viewport: PlanarViewport, points: Types.Point2[]) {
  const [cx, cy] = viewport.worldToCanvas(CENTER);
  const [x1, y1] = viewport.worldToCanvas([
    CENTER[0],
    CENTER[1] + 10,
    CENTER[2],
  ]);
  const perMillimetre = Math.hypot(x1 - cx, y1 - cy) / 10;
  return points.map(([x, y]) => Math.hypot(x - cx, y - cy) / perMillimetre);
}

/** The share of `points` that lie within `pixels` of one of `others`. */
function shareNear(points: Types.Point2[], others: Types.Point2[], pixels = 2) {
  const near = points.filter(([x, y]) =>
    others.some(
      ([u, v]) => Math.abs(u - x) <= pixels && Math.abs(v - y) <= pixels
    )
  );
  return points.length ? near.length / points.length : 0;
}

/** The distance of the centre of the sphere from the plane that the viewport
 * draws, the plane of the focal point of its camera. */
function heightOfCenter(viewport: PlanarViewport) {
  const { focalPoint, viewPlaneNormal } = viewport
    .getResolvedView()
    .toICamera();
  return CENTER.reduce(
    (sum, value, i) => sum + (value - focalPoint[i]) * viewPlaneNormal[i],
    0
  );
}

/** The viewport draws the circle where the sphere crosses the plane that it
 * draws. The faces of the sphere cut it a little inside the circle. */
function expectCut(viewport: PlanarViewport) {
  const height = heightOfCenter(viewport);
  const points = redPixels(viewport);
  const radii = radiiOf(viewport, points);
  const cutRadius = Math.sqrt(RADIUS * RADIUS - height * height);
  expect(Math.abs(height)).toBeLessThan(RADIUS - 1);
  expect(points.length).toBeGreaterThan(40);
  expect(Math.min(...radii)).toBeGreaterThan(cutRadius - 1.5);
  expect(Math.max(...radii)).toBeLessThan(cutRadius + 1);
}

test.each([
  ['a volume', 'canvasCpuSlice', 'vtkCpuSlice'],
  ['images', 'canvasFrame', 'vtkFrame'],
] as const)(
  'on the CPU, the cut of a surface through %s is drawn in the canvas where the GPU draws it, and follows a scroll',
  async (_data, cpuMode, gpuMode) => {
    const cpu = await viewportOf(cpuMode);
    const gpu = await viewportOf(gpuMode);
    expect(cpu.viewport.getRenderPlan()[0].draw).toBe('canvas');
    expect(gpu.viewport.getRenderPlan()[0].draw).toBe('webgl');

    await showSphere([cpu.viewport, gpu.viewport]);
    for (const ctx of [cpu, gpu]) await moveTo(ctx, 10);

    const onCpu = redPixels(cpu.viewport);
    const onGpu = redPixels(gpu.viewport);
    expect(onCpu.length).toBeGreaterThan(40);
    expect(onCpu.length).toBeGreaterThan(onGpu.length * 0.6);
    expect(onCpu.length).toBeLessThan(onGpu.length * 1.6);
    expect(shareNear(onCpu, onGpu)).toBeGreaterThan(0.95);
    expect(shareNear(onGpu, onCpu)).toBeGreaterThan(0.95);
    expectCut(cpu.viewport);
    // inspect() says that both draw it, as they do.
    for (const { viewport } of [cpu, gpu]) {
      const row = context.forViewport(viewport).inspect({ segmentationId: id });
      expect(row?.representation).toBe(Surface);
      expect(row?.wouldDraw).toBe(true);
    }

    // Three slices on, the cut has another size; past the sphere nothing is
    // drawn.
    const height = heightOfCenter(cpu.viewport);
    await moveTo(cpu, 13);
    expect(Math.abs(heightOfCenter(cpu.viewport) - height)).toBeCloseTo(3, 5);
    expectCut(cpu.viewport);
    await moveTo(cpu, 17);
    expect(Math.abs(heightOfCenter(cpu.viewport))).toBeGreaterThan(RADIUS);
    expect(redPixels(cpu.viewport)).toEqual([]);
    await moveTo(cpu, 8);
    expectCut(cpu.viewport);
  }
);

test('on the CPU, the cut of a surface follows a change of orientation', async () => {
  const cpu = await viewportOf('canvasCpuSlice');
  await showSphere([cpu.viewport]);
  await moveTo(cpu, 10);
  expectCut(cpu.viewport);

  cpu.viewport.setOrientation(CoreEnums.OrientationAxis.SAGITTAL);
  await twoFrames();

  const { viewPlaneNormal } = cpu.viewport.getResolvedView().toICamera();
  expect(Math.abs(viewPlaneNormal[0])).toBeCloseTo(1, 5);
  expectCut(cpu.viewport);
});

test.each(['canvasCpuSlice', 'vtkCpuSlice'] as const)(
  'the cut of a surface follows a turn of the plane, on %s',
  async (renderMode) => {
    const ctx = await viewportOf(renderMode);
    await showSphere([ctx.viewport]);
    await moveTo(ctx, 12);
    expectCut(ctx.viewport);

    // A turn of 30 degrees about the view up, through the focal point. The
    // slice that the view draws is not a slice of the volume.
    const camera = ctx.viewport.getResolvedView().toICamera();
    const angle = Math.PI / 6;
    const [nx, ny, nz] = camera.viewPlaneNormal;
    const [ux, uy, uz] = camera.viewUp;
    const cross = [uy * nz - uz * ny, uz * nx - ux * nz, ux * ny - uy * nx];
    const turned = [nx, ny, nz].map(
      (n, i) => n * Math.cos(angle) + cross[i] * Math.sin(angle)
    ) as Types.Point3;

    ctx.viewport.setOrientation({
      viewPlaneNormal: turned,
      viewUp: camera.viewUp,
    });
    await twoFrames();

    const { viewPlaneNormal } = ctx.viewport.getResolvedView().toICamera();
    expect(viewPlaneNormal[2]).toBeCloseTo(Math.cos(angle) * nz, 2);
    expectCut(ctx.viewport);
  }
);

test('on the CPU, a surface with renderFullSurface draws its cut, and on the GPU the whole surface', async () => {
  const cpu = await viewportOf('canvasCpuSlice');
  const gpu = await viewportOf('vtkCpuSlice');
  for (const ctx of [cpu, gpu]) await moveTo(ctx, 12);
  segmentation.setDefaultStyle(Surface, { renderFullSurface: true });
  try {
    await showSphere([cpu.viewport, gpu.viewport]);
    for (const ctx of [cpu, gpu]) await moveTo(ctx, 12);

    expectCut(cpu.viewport);
    // The GPU draws the faces of the sphere in front of the slice, a disk.
    const radii = radiiOf(gpu.viewport, redPixels(gpu.viewport));
    expect(Math.min(...radii)).toBeLessThan(1);
  } finally {
    segmentation.setDefaultStyle(Surface, { renderFullSurface: false });
  }
});

test('a pane that draws on the CPU after its WebGL context is lost keeps drawing the cut of a surface', async () => {
  const ctx = await viewportOf('vtkCpuSlice');
  const { viewport, renderingEngine, displaySetId } = ctx;
  await viewport.setDisplaySets({
    displaySetId,
    options: {
      orientation: CoreEnums.OrientationAxis.AXIAL,
      renderBackend: 'auto',
    },
  });
  await viewport.ensureVolume();
  await showSphere([viewport]);
  await moveTo(ctx, 10);
  expect(viewport.getRenderPlan()[0].draw).toBe('webgl');
  expectCut(viewport);

  const retry = () => undefined;
  recordLostContext(renderingEngine.id, retry);
  try {
    await vi.waitFor(
      () => expect(viewport.getRenderPlan()[0].reason).toBe('contextLost'),
      { timeout: 6000 }
    );
    await vi.waitFor(
      async () => {
        await renderAndWait(ctx.element, viewport);
        expect(viewport.getRenderPlan()[0].draw).toBe('canvas');
        expectCut(viewport);
      },
      { timeout: 6000 }
    );
    await moveTo(ctx, 13);
    expectCut(viewport);
  } finally {
    clearLostContext(renderingEngine.id, retry);
  }
});
