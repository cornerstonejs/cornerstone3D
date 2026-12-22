import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  metaData,
  RenderingEngine,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  destroy,
  Enums as ToolEnums,
  init,
  LengthTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import MeasurementReport from '../../packages/adapters/src/adapters/Cornerstone3D/MeasurementReport';
import {
  greyAt,
  mouseDrag,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness';

// A jump to a measurement of a DICOM SR, and an undo that goes back to one.
// The SR names the plane of the measurement and no up direction: the pane
// shows it as the standard view does, not mirrored and not turned by the line.

const { OrientationAxis, ViewportType } = Enums;
const FRAME = 'held-frame';
const SLICE = 7;
const LIGHT = 250;

let stack: HeldImageStack;
let engine: RenderingEngine;
let element: HTMLDivElement;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  coreInit();
  init();
  // A light block at the front left of the patient: the upper right corner of
  // a standard axial picture.
  stack = registerHeldImageStack({
    name: 'ct',
    size: 32,
    sliceCount: 16,
    value: (slice, column, row) =>
      column >= 22 && row < 10 ? LIGHT : 10 * slice,
  });
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
  engine = new RenderingEngine('engine');
  element = document.createElement('div');
  element.style.width = element.style.height = '256px';
  document.body.appendChild(element);
});

afterEach(() => {
  annotation.state.removeAllAnnotations();
  ToolGroupManager.destroy();
  engine.destroy();
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element.remove();
  destroy();
});

/** The annotation that the adapter makes of a 2D measurement on an image. */
const scoord = () =>
  MeasurementReport.processSCOORDGroup({
    SCOORDGroup: {
      GraphicData: [6, 12, 18, 20],
      ContentSequence: {
        ReferencedSOPSequence: { ReferencedSOPInstanceUID: '1.2.7' },
      },
    },
    toolType: LengthTool.toolName,
    sopInstanceUIDToImageIdMap: { '1.2.7:1': stack.imageIds[SLICE] },
    metadata: metaData,
  }).state.annotation;

/** The annotation that the adapter makes of points in the patient. */
const scoord3d = (...points: number[][]) =>
  MeasurementReport.processSCOORD3DGroup({
    SCOORD3DGroup: {
      ReferencedFrameOfReferenceUID: FRAME,
      GraphicData: points.flat(),
    },
    toolType: LengthTool.toolName,
  }).state.annotation;

const POINTS = [
  [6, 12, SLICE],
  [18, 20, SLICE],
];
const references: Array<[string, () => ReturnType<typeof scoord>]> = [
  ['SCOORD', scoord],
  ['SCOORD3D', () => scoord3d(...POINTS)],
  ['SCOORD3D from its other end', () => scoord3d(POINTS[1], POINTS[0])],
  [
    'SCOORD3D of a closed shape',
    () => scoord3d(...POINTS, [20, 14, SLICE], [9, 5, SLICE], [6, 12, SLICE]),
  ],
];

const rounded = (vector: ArrayLike<number>) =>
  Array.from(vector, (value) => Math.round(value * 1e4) / 1e4 + 0);

function expectStandardAxialSlice(viewport: PlanarViewport) {
  const { viewPlaneNormal, viewUp, focalPoint } = viewport
    .getResolvedView()
    .toICamera();

  expect(rounded(viewPlaneNormal)).toEqual([0, 0, -1]);
  expect(rounded(viewUp)).toEqual([0, -1, 0]);
  expect(focalPoint[2]).toBeCloseTo(SLICE, 4);

  const corners = [
    [0.9, 0.1],
    [0.1, 0.1],
    [0.9, 0.9],
    [0.1, 0.9],
  ].map(([x, y]) => greyAt(viewport, x, y));

  expect(corners[0]).toBeGreaterThan(LIGHT - 5);
  corners.slice(1).forEach((grey) => {
    expect(Math.abs(grey - 10 * SLICE)).toBeLessThan(4);
  });
}

describe.each(['gpu', 'cpu'] as const)('On the %s', (renderBackend) => {
  async function mount(orientation?: Enums.OrientationAxis) {
    engine.enableElement({
      viewportId: 'pane',
      type: ViewportType.PLANAR,
      element,
    });

    const viewport = engine.getViewport<PlanarViewport>('pane');

    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: {
        renderBackend,
        orientation,
        initialImageIdIndex: SLICE,
        appearance: { voiRange: { lower: 0, upper: 255 } },
      },
    });
    await wait(200);

    return viewport;
  }

  const starts = [OrientationAxis.SAGITTAL, OrientationAxis.CORONAL];

  test.each(
    references.flatMap(([name, make]) =>
      starts.map((from) => ({ name, make, from }))
    )
  )(
    'a jump to a $name from the $from view shows the standard axial slice',
    async ({ make, from }) => {
      const viewport = await mount(OrientationAxis.AXIAL);
      const { metadata } = make();

      viewport.setOrientation(from);
      await wait(200);
      expect(
        viewport.isReferenceViewable(metadata, {
          withNavigation: true,
          withOrientation: true,
        })
      ).toBe(true);

      viewport.setViewReference(metadata);
      await wait(250);

      expectStandardAxialSlice(viewport);
    }
  );

  test('a jump to a line keeps a view that holds it, though a line lies in other planes too', async () => {
    const viewport = await mount(OrientationAxis.CORONAL);
    const alongX = scoord3d([6, 12, SLICE], [18, 12, SLICE]);

    viewport.setViewReference(alongX.metadata);

    const camera = viewport.getResolvedView().toICamera();

    expect(rounded(camera.viewPlaneNormal)).toEqual([0, -1, 0]);
    expect(rounded(camera.viewUp)).toEqual([0, 0, 1]);
    expect(camera.focalPoint[1]).toBeCloseTo(12, 4);
  });

  test('a jump keeps a view that shows the plane already, however it is turned', async () => {
    const viewport = await mount(OrientationAxis.AXIAL);
    const viewUp: Types.Point3 = [1, 0, 0];

    viewport.setOrientation({ viewPlaneNormal: [0, 0, 1], viewUp });
    for (const [, make] of references) {
      viewport.setImageIdIndex(2);
      viewport.setViewReference(make().metadata);

      const camera = viewport.getResolvedView().toICamera();

      expect(rounded(camera.viewPlaneNormal)).toEqual([0, 0, 1]);
      expect(rounded(camera.viewUp)).toEqual(viewUp);
      expect(camera.focalPoint[2]).toBeCloseTo(SLICE, 4);
    }
  });

  test.each(references.slice(0, 3))(
    'undo of an edit of an imported %s shows the standard axial slice',
    async (_name, make) => {
      addTool(LengthTool);
      const group = ToolGroupManager.createToolGroup('group');
      group.addTool(LengthTool.toolName);
      const viewport = await mount();
      group.addViewport('pane', engine.id);
      group.setToolActive(LengthTool.toolName, {
        bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
      });

      const imported = make();
      const points = POINTS.map((point) => [...point]) as Types.Point3[];
      Object.assign(imported.data.handles, { points, activeHandleIndex: null });
      Object.assign(imported, { highlighted: false, invalidated: true });
      annotation.state.addAnnotation(imported as never, element);
      viewport.render();
      await wait(200);

      const from = viewport.worldToCanvas(points[1]);
      const to = viewport.worldToCanvas([24, 24, SLICE]);
      await mouseDrag(element, from as never, to as never);
      await wait(100);
      expect(rounded(imported.data.handles.points[1])).not.toEqual(POINTS[1]);

      viewport.setOrientation(OrientationAxis.SAGITTAL);
      await wait(400);
      expect(
        rounded(viewport.getResolvedView().toICamera().viewPlaneNormal)
      ).toEqual([1, 0, 0]);

      utilities.HistoryMemo.DefaultHistoryMemo.undo();
      await wait(400);

      expect(rounded(imported.data.handles.points[1])).toEqual(POINTS[1]);
      expectStandardAxialSlice(viewport);
    }
  );
});
