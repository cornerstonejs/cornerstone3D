import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  eventTarget,
  geometryLoader,
  imageLoader,
  metaData,
  type PlanarViewport,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  annotation,
  context,
  Enums,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  unload,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import * as polySeg from '../../packages/polymorphic-segmentation/src';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { getConfig, setConfig } from '../../packages/tools/src/config';
import { getSurfaceActorEntry } from '../../packages/tools/src/stateManagement/segmentation/helpers/getSegmentationActor';
import {
  renderAndWait,
  setupTools,
  type HarnessRenderMode,
  type ToolsContext,
} from './harness';

// Contours as labelmaps and surfaces on screen, with the real PolySeg worker:
// each phase of a 4D series shows its own contours, no segmentation waits for
// the conversion of another one, and a load does not hold back a cut.

const { Contour, Labelmap, Surface } = Enums.SegmentationRepresentations;
const RED: Types.Color = [255, 0, 0, 255];
const BLUE: Types.Color = [0, 0, 255, 255];
let ctx: ToolsContext;
const cleanups: Array<() => void> = [];
afterEach(() => {
  segmentation.removeAllSegmentations();
  ctx?.cleanup();
  cleanups.splice(0).forEach((cleanup) => cleanup());
  ctx = undefined;
  vi.restoreAllMocks();
});

const wait = (check: () => void) =>
  vi.waitFor(check, { timeout: 8000, interval: 20 });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The converter of the application, with replaced parts. */
function usePolySeg(parts: Partial<typeof polySeg> = {}) {
  const config = getConfig();
  setConfig({
    ...config,
    addons: { ...config.addons, polySeg: { ...polySeg, ...parts } },
  } as never);
  cleanups.push(() => setConfig(config));
}

/** The colors of the picture at points of the patient, read in one go. */
function colorsAt(
  pane: { canvas: HTMLCanvasElement } & PlanarViewport,
  points: Types.Point3[]
) {
  const { canvas } = pane;
  const { width, height, clientWidth, clientHeight } = canvas;
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  const context2d = copy.getContext('2d');
  context2d.drawImage(canvas, 0, 0);
  const { data } = context2d.getImageData(0, 0, width, height);
  return points.map((point) => {
    const [left, top] = pane.worldToCanvas(point);
    const x = Math.floor((left * width) / clientWidth);
    const y = Math.floor((top * height) / clientHeight);
    const isInside = x >= 0 && y >= 0 && x < width && y < height;
    const pixel = 4 * (y * width + x);
    const [r, g, b] = isInside ? data.subarray(pixel, pixel + 3) : [0, 0, 0];
    return r - Math.max(g, b) > 20
      ? 'red'
      : b - Math.max(r, g) > 20
        ? 'blue'
        : '';
  });
}

/** The color of the picture at a point of the patient. */
const colorAt = (
  pane: { canvas: HTMLCanvasElement } & PlanarViewport,
  point: Types.Point3
) => colorsAt(pane, [point])[0];

const square = (x: number, y: number, width: number, z: number) =>
  [
    [x, y],
    [x + width, y],
    [x + width, y + width],
    [x, y + width],
  ].map(([a, b]) => [a - 0.5, b - 0.5, z]) as Types.Point3[];

function draw(
  segmentationId: string,
  polyline: Types.Point3[],
  metadata: Record<string, unknown>,
  segmentIndex = 1
) {
  return annotation.state.addAnnotation({
    highlighted: false,
    invalidated: false,
    isLocked: false,
    isVisible: true,
    metadata: {
      toolName: Freehand.toolName,
      viewPlaneNormal: [0, 0, -1],
      ...metadata,
    },
    data: {
      handles: { points: [], activeHandleIndex: null },
      contour: { closed: true, polyline },
      segmentation: { segmentationId, segmentIndex },
    },
  } as unknown as ToolTypes.Annotation);
}

async function addPane(
  displaySetId: string,
  orientation: Core.OrientationAxis
) {
  const element = document.createElement('div');
  element.style.cssText = 'width:256px;height:256px';
  document.body.appendChild(element);
  cleanups.push(() => element.remove());
  const viewportId = 'pane-' + document.querySelectorAll('div').length;
  ctx.renderingEngine.enableElement({
    viewportId,
    type: Core.ViewportType.PLANAR,
    element,
    defaultOptions: { orientation },
  });
  const viewport = ctx.renderingEngine.getViewport<PlanarViewport>(viewportId);
  await viewport.setDisplaySets({ displaySetId, options: { orientation } });
  return viewport;
}

describe.each([
  ['the acquired images', Core.OrientationAxis.ACQUISITION],
  ['the volume', Core.OrientationAxis.AXIAL],
])('contours on phases 10 and 20, on panes that draw %s', (_, orientation) => {
  const A: Types.Point3 = [14, 14, 2];
  const B: Types.Point3 = [46, 46, 2];
  const SHARED: Types.Point3 = [32, 54, 2];

  async function start(representation = Labelmap) {
    ctx = await setupTools({
      tools: [Freehand],
      viewport: { skipDisplaySets: true, width: 256, height: 256, orientation },
    });
    const compute = vi.fn(polySeg.computeLabelmapData);
    usePolySeg({ computeLabelmapData: compute });
    const study = createStudy();
    cleanups.push(study.dispose);
    const { displaySetId, imageIds } = study;
    await ctx.viewport.setDisplaySets({
      displaySetId,
      options: { orientation },
    });
    const panes = [
      ctx.viewport,
      await addPane(displaySetId, orientation),
      await addPane(displaySetId, orientation),
    ];
    const show = async (pane: PlanarViewport, phase: number) => {
      pane.setViewState({ dimensionGroupNumber: phase });
      pane.render();
    };
    if (orientation === Core.OrientationAxis.AXIAL)
      for (const pane of panes) await pane.ensureVolume();
    for (const [i, phase] of [10, 20, 5].entries()) await show(panes[i], phase);

    const FrameOfReferenceUID = ctx.viewport.getFrameOfReferenceUID();
    segmentation.addSegmentations([
      {
        segmentationId: 'rt',
        segments: { 1: { color: RED }, 2: { color: BLUE } },
        source: { FrameOfReferenceUID },
        representation: { type: Contour },
      },
    ]);
    const on = (phase: number, [x, y, z]: Types.Point3, segmentIndex = 1) =>
      draw(
        'rt',
        square(x - 4, y - 4, 9, z),
        {
          FrameOfReferenceUID,
          displaySetId,
          dimensionGroupNumber: phase,
          referencedImageId: imageIds[(phase - 1) * 5 + z],
        },
        segmentIndex
      );
    on(10, A);
    on(20, B);
    for (const pane of panes)
      segmentation
        .get('rt')
        .display.forViewport(pane)
        .setRepresentation(representation);
    const colors = (pane: PlanarViewport) =>
      [A, B, SHARED].map((point) => colorAt(pane as never, point));
    const phases = () =>
      compute.mock.calls.map(([, options]) => options.dimensionGroupNumber);
    return { study, panes, show, on, colors, phases };
  }

  test('show the mask of the phase on display, made once and when it is needed', async () => {
    const { panes, show, colors, phases } = await start();
    const [ten, twenty, five] = panes;
    await wait(() => {
      expect(colors(ten)).toEqual(['red', '', '']);
      expect(colors(twenty)).toEqual(['', 'red', '']);
    });
    expect(colors(five)).toEqual(['', '', '']);
    expect(phases().sort()).toEqual([10, 20]);

    // One pane goes through the phases. The others stay as they are.
    for (const [phase, expected] of [
      [10, ['red', '', '']],
      [5, ['', '', '']],
      [20, ['', 'red', '']],
      [15, ['', '', '']],
      [10, ['red', '', '']],
    ] as const) {
      await show(five, phase);
      await wait(() => expect(colors(five)).toEqual(expected));
      await sleep(60);
      expect(colors(five)).toEqual(expected);
      expect(colors(ten)).toEqual(['red', '', '']);
      expect(colors(twenty)).toEqual(['', 'red', '']);
    }
    expect(phases()).toHaveLength(2);
    // The two masks are one 4D labelmap, and no helper volume is left.
    expect(
      segmentation.state.getSegmentation('rt').representationData.Labelmap
        .imageIds
    ).toHaveLength(10);
    const masks = () =>
      cache.getVolumes().filter((v) => !v.volumeId.startsWith('cornerstone'));
    expect(masks()).toHaveLength(1);
    unload({ segmentationId: 'rt' });
    await wait(() => expect(masks()).toEqual([]));
  }, 30000);

  test('follow the shared playback without telling the application of an edit', async () => {
    const { study, panes, colors, phases } = await start();
    const [follower] = panes;
    if (orientation === Core.OrientationAxis.ACQUISITION) return;
    follower.setViewState({ dimensionGroupNumber: undefined });
    const modified = vi.fn();
    const name = Enums.Events.SEGMENTATION_DATA_MODIFIED;
    eventTarget.addEventListener(name, modified);
    cleanups.push(() => eventTarget.removeEventListener(name, modified));
    for (const [phase, expected] of [
      [20, ['', 'red', '']],
      [10, ['red', '', '']],
      [5, ['', '', '']],
      [20, ['', 'red', '']],
    ] as const) {
      study.volume.dimensionGroupNumber = phase;
      follower.render();
      await wait(() => expect(colors(follower)).toEqual(expected));
    }
    expect(phases()).toHaveLength(2);
    expect(modified).not.toHaveBeenCalled();
  }, 30000);

  test('show a contour of a new segment on its phase', async () => {
    const { panes, on, colors } = await start();
    const [ten, twenty] = panes;
    await wait(() => expect(colors(ten)).toEqual(['red', '', '']));
    await wait(() => expect(colors(twenty)).toEqual(['', 'red', '']));
    on(10, SHARED, 2);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      'rt'
    );
    // The mask stays until the new one is there.
    for (let i = 0; i < 5; i++) {
      expect(colors(ten)[0]).toBe('red');
      await sleep(5);
    }
    await wait(() => expect(colors(ten)).toEqual(['red', '', 'blue']));
    await sleep(200);
    expect(colors(ten)).toEqual(['red', '', 'blue']);
    expect(colors(twenty)).toEqual(['', 'red', '']);
  }, 30000);
});

test('a 3D pane shows the surface of the contours of its phase', async () => {
  ctx = await setupTools({
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  usePolySeg();
  const study = createStudy();
  cleanups.push(study.dispose);
  const { displaySetId, imageIds } = study;
  await ctx.viewport.setDisplaySets({ displaySetId });
  const FrameOfReferenceUID = ctx.viewport.getFrameOfReferenceUID();
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: { color: RED } },
      source: { FrameOfReferenceUID },
      representation: { type: Contour },
    },
  ]);
  for (const [phase, x] of [
    [10, 8],
    [20, 40],
  ])
    for (const z of [1, 2, 3])
      draw('rt', square(x, x, 9, z), {
        FrameOfReferenceUID,
        displaySetId,
        dimensionGroupNumber: phase,
        referencedImageId: imageIds[(phase - 1) * 5 + z],
      });
  const element = document.createElement('div');
  element.style.cssText = 'width:256px;height:256px';
  document.body.appendChild(element);
  cleanups.push(() => element.remove());
  ctx.renderingEngine.enableElement({
    viewportId: 'three',
    type: Core.ViewportType.VOLUME_3D,
    element,
  });
  const three = ctx.renderingEngine.getViewport<VolumeViewport3D>('three');
  await three.setDisplaySets({ displaySetId });
  segmentation.get('rt').display.forViewport(three).setRepresentation(Surface);
  const extent = () => {
    const meshes = three.getActors().filter((a) => a.representationUID);
    if (meshes.length !== 1) return;
    const { points } = cache.getGeometry(meshes[0].referencedId)
      .data as Types.ISurface;
    const xs = Array.from(points).filter((_, i) => i % 3 === 0);
    return [Math.min(...xs), Math.max(...xs)].map(Math.round);
  };
  for (const [phase, low, high] of [
    [10, 8, 17],
    [20, 40, 49],
    [10, 8, 17],
  ]) {
    three.setViewState({ dimensionGroupNumber: phase });
    three.render();
    await wait(() => {
      const [from, to] = extent();
      expect(Math.abs(from - low)).toBeLessThan(2);
      expect(Math.abs(to - high)).toBeLessThan(2);
    });
  }
}, 30000);

describe.each<[HarnessRenderMode]>([['vtkCpuSlice'], ['vtkGpuVolumeSlice']])(
  'while one segmentation is converted, on a pane of %s',
  (renderMode) => {
    async function start() {
      ctx = await setupTools({
        viewport: {
          renderMode,
          stack: { sliceCount: 12 },
          width: 256,
          height: 256,
        },
      });
      let finish: () => void;
      const stalled = new Promise<void>((resolve) => (finish = resolve));
      const compute = vi.fn(
        async (...args: Parameters<typeof polySeg.computeSurfaceData>) => {
          await stalled;
          return polySeg.computeSurfaceData(...args);
        }
      );
      usePolySeg({ computeSurfaceData: compute });
      const { viewport, imageIds, displaySetId } = ctx;
      const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();
      const add = (segmentationId: string, color: Types.Color) =>
        segmentation.addSegmentations([
          {
            segmentationId,
            segments: { 1: { color } },
            source: { FrameOfReferenceUID, displaySetId },
            representation: { type: Contour },
          },
        ]);
      add('mask', RED);
      add('slow', BLUE);
      // The mask is on slices 2 to 5, at another place on each.
      const at = (z: number): Types.Point3 => [10 + 10 * (z - 2), 20, z];
      for (let z = 2; z <= 5; z++) {
        const [x, y] = at(z);
        draw('mask', square(x - 4, y - 4, 9, z), {
          FrameOfReferenceUID,
          displaySetId,
          referencedImageId: imageIds[z],
        });
        draw('slow', square(20, 40, 12, z), {
          FrameOfReferenceUID,
          displaySetId,
          referencedImageId: imageIds[z],
        });
      }
      const depth = () =>
        Math.round(viewport.getViewReference().cameraFocalPoint[2]);
      const scroll = async (z: number) => {
        for (const step of [1, -1]) {
          for (let far = Infinity; Math.abs(depth() - z) < far; ) {
            far = Math.abs(depth() - z);
            if (far) await viewport.scroll(step);
          }
        }
        expect(depth()).toBe(z);
      };
      const display = (id: string) =>
        segmentation.get(id).display.forViewport(viewport);
      const slices = () =>
        [2, 3, 4, 5].filter((z) => {
          const [x, y] = at(z);
          return colorAt(viewport as never, [x, y, z]) === 'red';
        });
      await scroll(3);
      display('mask').setRepresentation(Labelmap);
      await wait(() => expect(slices()).toEqual([3]));
      display('slow').setRepresentation(Surface);
      await wait(() => expect(compute).toHaveBeenCalled());
      /** What the pane shows of the segmentation that is converted. */
      const slow = () => !!getSurfaceActorEntry(viewport, 'slow', 1);
      return { scroll, display, slices, finish, slow };
    }

    test('the others follow a scroll, hide and come back at once', async () => {
      const { scroll, display, slices, finish, slow } = await start();
      const quick = (check: () => void) =>
        vi.waitFor(check, { timeout: 1000, interval: 10 });
      for (const z of [4, 5, 2]) {
        await scroll(z);
        await quick(() => expect(slices()).toEqual([z]));
      }
      display('mask').setVisible(false);
      await quick(() => expect(slices()).toEqual([]));
      display('mask').setVisible(true);
      await quick(() => expect(slices()).toEqual([2]));

      expect(slow()).toBe(false);
      finish();
      await wait(() => expect(slow()).toBe(true));
      expect(slices()).toEqual([2]);
    }, 30000);

    test('a segmentation that is hidden before its conversion ends stays hidden', async () => {
      const { display, slices, finish, slow } = await start();
      display('slow').setVisible(false);
      finish();
      await sleep(400);
      expect(slow()).toBe(false);
      expect(slices()).toEqual([3]);
    }, 30000);
  }
);

test('a turn shows the cut of the contours while frames keep arriving', async () => {
  ctx = await setupTools({
    tools: [Freehand],
    viewport: {
      renderMode: 'vtkCpuSlice',
      orientation: Core.OrientationAxis.SAGITTAL,
      // An odd size, so that both planes lie on a slice.
      stack: { sliceCount: 65, rows: 65, columns: 65 },
      width: 256,
      height: 256,
    },
  });
  usePolySeg();
  const { viewport, element } = ctx;
  geometryLoader.createAndCacheGeometry('contours', {
    type: Core.GeometryType.CONTOUR,
    geometryData: {
      id: 'contours',
      frameOfReferenceUID: viewport.getFrameOfReferenceUID(),
      segmentIndex: 1,
      color: [255, 0, 0],
      data: Array.from({ length: 30 }, (_, k) => ({
        type: Core.ContourType.CLOSED_PLANAR,
        segmentIndex: 1,
        color: [255, 0, 0] as Types.Point3,
        // Wider along x than along y, so each plane has its own cut.
        points: [
          [12, 22],
          [52, 22],
          [52, 42],
          [12, 42],
        ].map(([x, y]) => [x, y, 16 + k] as Types.Point3),
      })),
    },
  });
  cleanups.push(() => cache.removeGeometryLoadObject('contours'));
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: { color: RED } },
      representation: { type: Contour, data: { geometryIds: ['contours'] } },
    },
  ]);
  /** The size of the drawn contour in millimetres. */
  const drawn = () => {
    const path =
      element.querySelector<SVGGraphicsElement>('svg.svg-layer path');
    if (!path) return 0;
    const { x, width, y } = path.getBBox();
    const [from, to] = [x, x + width].map((v) =>
      viewport.canvasToWorld([v, y])
    );
    return Math.round(Math.hypot(...from.map((v, i) => v - to[i])));
  };
  await wait(() => expect(drawn()).toBe(20));

  // A frame arrives every 30 ms, and each one renders the viewport.
  const feed = setInterval(() => viewport.render(), 30);
  cleanups.push(() => clearInterval(feed));
  const before = viewport.getSliceIndex();
  viewport.setViewState({ orientation: Core.OrientationAxis.CORONAL });
  viewport.render();
  const turned = performance.now();
  await vi.waitFor(() => expect(drawn()).toBe(40), {
    timeout: 3000,
    interval: 10,
  });
  expect(performance.now() - turned).toBeLessThan(2500);
  // No new slice announced the turn, so only the renders did.
  expect(viewport.getSliceIndex()).toBe(before);
}, 30000);

test('fills the border pieces of a 5.29.8 file on screen, and no line', async () => {
  const [rows, columns] = [12, 16];
  const ids = ['border:0', 'border:1', 'border:2'];
  const bytes = await fetch(
    new URL(
      '../../packages/polymorphic-segmentation/test/fixtures/rtstruct-5.29.8.dcm',
      import.meta.url
    )
  ).then((response) => response.arrayBuffer());
  const { dict } = DicomMessage.readFile(bytes);
  const report = DicomMetaDictionary.naturalizeDataset(dict) as never as {
    ROIContourSequence: {
      ReferencedROINumber: number;
      ContourSequence: {
        ContourGeometricType: string;
        ContourData: number[];
      }[];
    }[];
  };
  const list = <T>(value: T | T[]) => (Array.isArray(value) ? value : [value]);

  ctx = await setupTools({
    tools: [Freehand],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  const provider = (type: string, id: string) => {
    const k = ids.indexOf(id);
    if (k < 0) return;
    if (type === 'imagePlaneModule')
      return {
        frameOfReferenceUID: '1.2.3',
        imagePositionPatient: [-41.3, 12.7, 905.625 + 2 * k],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        columnPixelSpacing: 0.6,
        rowPixelSpacing: 1.1,
        pixelSpacing: [1.1, 0.6],
        rows,
        columns,
      };
    if (type === 'generalSeriesModule')
      return { modality: 'CT', seriesInstanceUID: '2' };
  };
  metaData.addProvider(provider, 1e6);
  cleanups.push(() => metaData.removeProvider(provider));
  ids.forEach((id, k) =>
    imageLoader.createAndCacheLocalImage(id, {
      dimensions: [columns, rows],
      spacing: [0.6, 1.1],
      origin: [-41.3, 12.7, 905.625 + 2 * k],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: '1.2.3',
      scalarData: new Uint8Array(rows * columns).fill(100),
    })
  );
  displaySetRegistry.add('border', { imageIds: ids });
  await ctx.viewport.setDisplaySets({ displaySetId: 'border' });

  const line = [
    [9, 5],
    [9, 8],
    [14, 8],
    [14, 5],
  ].map(([x, y]) => [-41.3 + 0.6 * x, 12.7 + 1.1 * y, 905.625] as Types.Point3);
  const rois = list(report.ROIContourSequence).map((roi, i) => ({
    segmentIndex: Number(roi.ReferencedROINumber),
    // The file is read without its image references, as from a writer that
    // names none.
    contours: list(roi.ContourSequence)
      .map((contour) => {
        const data = Array.from(contour.ContourData, Number);
        return {
          type: contour.ContourGeometricType,
          points: Array.from(
            { length: data.length / 3 },
            (_, n) => data.slice(3 * n, 3 * n + 3) as Types.Point3
          ),
        };
      })
      .concat(i ? [] : [{ type: 'OPEN_PLANAR', points: line }]),
  }));
  for (const { segmentIndex, contours } of rois) {
    const id = 'roi' + segmentIndex;
    geometryLoader.createAndCacheGeometry(id, {
      type: Core.GeometryType.CONTOUR,
      geometryData: {
        id,
        frameOfReferenceUID: '1.2.3',
        segmentIndex,
        color: [255, 0, 0],
        data: contours.map((contour) => ({
          ...contour,
          segmentIndex,
          color: [255, 0, 0],
        })) as never,
      },
    });
    cleanups.push(() => cache.removeGeometryLoadObject(id));
  }
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: Object.fromEntries(rois.map((r) => [r.segmentIndex, {}])),
      representation: {
        type: Contour,
        data: {
          geometryIds: rois.map((r) => 'roi' + r.segmentIndex),
          referencedImageIds: ids,
        },
      },
    },
  ]);
  context.forViewport(ctx.viewport).configure({ activeSegmentationId: 'rt' });
  const fills = () =>
    [
      ...ctx.element.querySelectorAll(
        'svg.svg-layer path, svg.svg-layer polyline'
      ),
    ]
      .filter((node) => Number(node.getAttribute('stroke-width')) > 0)
      .map((node) => Number(node.getAttribute('fill-opacity')));
  await ctx.viewport.setImageIdIndex(0);
  await renderAndWait(ctx.element, ctx.viewport);
  const onSlice = rois
    .flatMap((r) => r.contours)
    .filter(
      (c) => c.points.length > 1 && Math.abs(c.points[0][2] - 905.63) < 0.1
    );
  expect(onSlice.length).toBeGreaterThan(4);
  await wait(() => expect(fills()).toHaveLength(onSlice.length));
  expect(fills().filter((opacity) => opacity === 0)).toHaveLength(1);
}, 30000);

test('a contour on an axial pane of a tilted series covers that plane alone', async () => {
  // Rows along x, and slices tilted by 10 degrees about them.
  const [cos, sin] = [Math.cos, Math.sin].map((f) => f(Math.PI / 18));
  const direction = [1, 0, 0, 0, cos, sin, 0, -sin, cos] as Types.Mat3;
  const [size, count, step] = [64, 40, 1.5];
  const ids = Array.from({ length: count }, (_, k) => 'tilted:' + k);
  const origin = (k: number) =>
    [-32, -30, 100].map((v, i) => v + k * step * direction[6 + i]);
  const provider = (type: string, id: string) => {
    const k = ids.indexOf(id);
    if (k < 0) return;
    if (type === 'imagePlaneModule')
      return {
        frameOfReferenceUID: '1.2.3',
        imagePositionPatient: origin(k),
        rowCosines: direction.slice(0, 3),
        columnCosines: direction.slice(3, 6),
        imageOrientationPatient: direction.slice(0, 6),
        columnPixelSpacing: 1,
        rowPixelSpacing: 1,
        pixelSpacing: [1, 1],
        rows: size,
        columns: size,
      };
    if (type === 'generalSeriesModule')
      return { modality: 'CT', seriesInstanceUID: '2' };
  };
  metaData.addProvider(provider, 1e6);
  cleanups.push(() => metaData.removeProvider(provider));
  ids.forEach((id, k) =>
    imageLoader.createAndCacheLocalImage(id, {
      dimensions: [size, size],
      spacing: [1, 1],
      origin: origin(k) as Types.Point3,
      direction,
      frameOfReferenceUID: '1.2.3',
      scalarData: new Uint8Array(size * size).fill(100),
    })
  );
  const displaySetId = 'tilted';
  displaySetRegistry.add(displaySetId, { imageIds: ids });
  const orientation = Core.OrientationAxis.AXIAL;
  ctx = await setupTools({
    tools: [Freehand],
    viewport: { skipDisplaySets: true, width: 256, height: 256, orientation },
  });
  usePolySeg();
  const { viewport } = ctx;
  await viewport.setDisplaySets({ displaySetId, options: { orientation } });
  await viewport.ensureVolume();
  await renderAndWait(ctx.element, viewport);

  const [x, y, z] = viewport.getViewReference().cameraFocalPoint;
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: { 1: { color: RED } },
      source: { FrameOfReferenceUID: '1.2.3', displaySetId },
      representation: { type: Contour },
    },
  ]);
  const half = 14.2;
  draw(
    'rt',
    [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
    ].map(([a, b]) => [x + a, y + b, z] as Types.Point3),
    { FrameOfReferenceUID: '1.2.3', displaySetId }
  );
  segmentation
    .get('rt')
    .display.forViewport(viewport)
    .setRepresentation(Labelmap);
  /** The part of the points in or around the contour that is red. */
  const red = (isInside: boolean) => {
    const depth = viewport.getViewReference().cameraFocalPoint[2];
    const points: Types.Point3[] = [];
    for (let a = -20.05; a < 21; a += 1.9)
      for (let b = -20.05; b < 21; b += 1.9) {
        const reach = Math.max(Math.abs(a), Math.abs(b));
        if (isInside ? reach < half - 1 : reach > half + 1)
          points.push([x + a, y + b, depth]);
      }
    const colors = colorsAt(viewport as never, points);
    return colors.filter((color) => color === 'red').length / points.length;
  };
  // A volume pane cuts the mask for a new plane in the frame after the scroll,
  // so a frame that was already requested still shows the cut before it. Let
  // the cut arrive, then check the picture that stays.
  const covers = async (parts: [number, number]) => {
    await wait(() => expect([red(true), red(false)]).toEqual(parts));
    await renderAndWait(ctx.element, viewport);
    expect([red(true), red(false)]).toEqual(parts);
  };
  await covers([1, 0]);
  for (const slices of [1, 1, 1, -4, -1, -1]) {
    await viewport.scroll(slices);
    const { cameraFocalPoint } = viewport.getViewReference();
    expect(Math.abs(cameraFocalPoint[2] - z)).toBeGreaterThan(1);
    await covers([0, 0]);
  }
  await viewport.scroll(3);
  await covers([1, 0]);
}, 30000);
