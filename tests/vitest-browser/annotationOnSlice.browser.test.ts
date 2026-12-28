import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  getRenderingEngine,
  imageLoader as csImageLoader,
  init,
  RenderingEngine,
  setRenderBackend,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { registerFakeImageStack } from './harness/fakeImageStack';
import {
  FAKE_VOLUME_LOADER_SCHEME,
  renderAndWait,
} from './harness/createPlanarViewport';

const { OrientationAxis, RenderBackends, ViewportType } = Enums;
const { filterAnnotationsForDisplay } = cornerstoneTools.utilities.planar;

/**
 * One geometric test decides whether an annotation shows on the slice on
 * display of a planar viewport, as in 3D Slicer, whether the viewport draws
 * the images or cuts the slice from their volume, on the GPU and on the CPU:
 * the slice reaches half the distance to the next slice on each side. A
 * Probe shows in any orientation when its point lies there, and a shape with
 * a plane, as a label of one point, on each slice that the depths of its
 * points reach, when its plane is parallel to the slice.
 */

const FRAME = 'VITEST_FAKE_FRAME_OF_REFERENCE';
const SLICES = 5;
const TILT = (1.5 * Math.PI) / 180;

type Pane = {
  name: string;
  orientation: Enums.OrientationAxis;
  renderBackend?: string;
  /** The world axis along the normal of the view. */
  axis: number;
};

const AXIAL_PANES: Pane[] = [
  { name: 'images', orientation: OrientationAxis.ACQUISITION, axis: 2 },
  { name: 'volume', orientation: OrientationAxis.AXIAL, axis: 2 },
  {
    name: 'images on the CPU',
    orientation: OrientationAxis.ACQUISITION,
    renderBackend: RenderBackends.CPU,
    axis: 2,
  },
  {
    name: 'volume on the CPU',
    orientation: OrientationAxis.AXIAL,
    renderBackend: RenderBackends.CPU,
    axis: 2,
  },
];

let cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()?.();
    } catch {
      // Best effort: a failed test must not leak into the next one.
    }
  }
  setRenderBackend(RenderBackends.Auto);
});

/** The tools of the annotations: a tool decides where its one point shows. */
function registerTools() {
  const tools = [cornerstoneTools.ProbeTool, cornerstoneTools.LabelTool];

  tools.forEach((Tool) => cornerstoneTools.addTool(Tool));
  cleanups.push(() =>
    tools.forEach((Tool) => cornerstoneTools.removeTool(Tool))
  );
}

function registerDisplaySet() {
  init();
  volumeLoader.registerVolumeLoader(
    FAKE_VOLUME_LOADER_SCHEME,
    cornerstoneStreamingImageVolumeLoader as unknown as Parameters<
      typeof volumeLoader.registerVolumeLoader
    >[1]
  );

  const stack = registerFakeImageStack({
    name: 'onSlice',
    sliceCount: SLICES,
    frameOfReferenceUID: FRAME,
  });
  const displaySetId = `onSlice-${utilities.uuidv4()}`;
  const volumeId = `${FAKE_VOLUME_LOADER_SCHEME}:${displaySetId}`;
  const renderingEngineId = `onSlice-engine-${utilities.uuidv4()}`;
  const renderingEngine = new RenderingEngine(renderingEngineId);

  displaySetRegistry.add(displaySetId, { imageIds: stack.imageIds, volumeId });
  cleanups.push(() => {
    getRenderingEngine(renderingEngineId)?.destroy();
    cache.purgeCache();
    stack.unregister();
    csImageLoader.unregisterAllImageLoaders();
    displaySetRegistry.clear?.();
    document.body.innerHTML = '';
  });

  return { imageIds: stack.imageIds, displaySetId, renderingEngine };
}

async function mountPane(
  renderingEngine: RenderingEngine,
  displaySetId: string,
  pane: Pane,
  index: number
): Promise<PlanarViewport> {
  const element = document.createElement('div');
  const viewportId = `onSlice-pane-${index}`;

  element.style.width = '256px';
  element.style.height = '256px';
  document.body.appendChild(element);
  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: { orientation: pane.orientation },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  await viewport.setDisplaySets({
    displaySetId,
    options: {
      orientation: pane.orientation,
      ...(pane.renderBackend ? { renderBackend: pane.renderBackend } : {}),
    },
  });

  if (pane.orientation !== OrientationAxis.ACQUISITION) {
    await viewport.ensureVolume();
  }

  await renderAndWait(element, viewport);

  return viewport;
}

function annotation(
  name: string,
  metadata: Record<string, unknown>,
  points: Types.Point3[],
  data: Record<string, unknown> = {}
) {
  return {
    annotationUID: name,
    isVisible: true,
    isLocked: false,
    invalidated: false,
    highlighted: false,
    metadata: { toolName: 'Length', FrameOfReferenceUID: FRAME, ...metadata },
    data: { handles: { points }, ...data },
  } as unknown as cornerstoneTools.Types.Annotation;
}

function probe(name: string, point: Types.Point3) {
  return annotation(name, { toolName: 'Probe', viewPlaneNormal: [0, 0, 1] }, [
    point,
  ]);
}

/** The annotations of the tests, on the images 1 mm apart from z = 0. */
function createAnnotations(imageIds: string[]) {
  // A contour 100 mm wide whose plane tilts by 1.5 degrees: its depth goes
  // from 0.69 mm to 3.31 mm, across the slices of z = 1, 2 and 3.
  const tilted = [-18, 82, 82, -18].map(
    (x, index) =>
      [x, index < 2 ? 10 : 20, 2 + (x - 32) * Math.tan(TILT)] as Types.Point3
  );

  return [
    annotation('length-2', { referencedImageId: imageIds[2] }, [
      [10, 10, 2],
      [40, 10, 2],
    ]),
    annotation(
      'tilted-contour',
      {
        toolName: 'PlanarFreehandROI',
        viewPlaneNormal: [-Math.sin(TILT), 0, Math.cos(TILT)],
      },
      [],
      { contour: { closed: true, polyline: tilted } }
    ),
    probe('probe', [20.3, 30.2, 2.4]),
    annotation('label', { toolName: 'Label', viewPlaneNormal: [0, 0, 1] }, [
      [20.3, 30.2, 2.4],
    ]),
    probe('probe-halfway', [20, 30, 2.5]),
    annotation(
      'other-frame',
      { FrameOfReferenceUID: 'other', viewPlaneNormal: [0, 0, 1] },
      [
        [10, 10, 2],
        [40, 10, 2],
      ]
    ),
    probe('nan-probe', [Number.NaN, 30, 2]),
  ];
}

/**
 * The names of the annotations that each slice of a pane keeps, by the
 * position of the slice along the normal axis of the view.
 */
async function keptOnEachSlice(
  viewport: PlanarViewport,
  axis: number,
  annotations: cornerstoneTools.Types.Annotation[]
): Promise<Record<string, string[]>> {
  const shown: Record<string, string[]> = {};

  for (let index = 0; index < viewport.getNumberOfSlices(); index++) {
    await viewport.setImageIdIndex(index);
    await renderAndWait(viewport.element, viewport);

    const { focalPoint } = viewport.getResolvedView().toICamera();
    const position = Math.round(focalPoint[axis] * 1000) / 1000;

    shown[position] = filterAnnotationsForDisplay(viewport, annotations)
      .map(({ annotationUID }) => annotationUID)
      .sort();
  }

  return shown;
}

function slicesOf(shown: Record<string, string[]>, name: string): number[] {
  return Object.keys(shown)
    .filter((position) => shown[position].includes(name))
    .map(Number)
    .sort((a, b) => a - b);
}

describe('An annotation shows on the slices of its place, however a planar viewport draws them', () => {
  test('the images and their volume, on the GPU and on the CPU, keep the same annotations on each slice', async () => {
    registerTools();
    const { imageIds, displaySetId, renderingEngine } = registerDisplaySet();
    const annotations = createAnnotations(imageIds);
    const tables: Record<string, Record<string, string[]>> = {};

    for (const [index, pane] of AXIAL_PANES.entries()) {
      const viewport = await mountPane(
        renderingEngine,
        displaySetId,
        pane,
        index
      );

      tables[pane.name] = await keptOnEachSlice(
        viewport,
        pane.axis,
        annotations
      );
    }

    const images = tables.images;

    expect(Object.keys(images)).toHaveLength(SLICES);
    for (const pane of AXIAL_PANES) {
      expect({ pane: pane.name, ...tables[pane.name] }).toEqual({
        pane: pane.name,
        ...images,
      });
    }
    expect(slicesOf(images, 'length-2')).toEqual([2]);
    expect(slicesOf(images, 'tilted-contour')).toEqual([1, 2, 3]);
    expect(slicesOf(images, 'probe')).toEqual([2]);
    expect(slicesOf(images, 'label')).toEqual([2]);
    expect(slicesOf(images, 'probe-halfway')).toHaveLength(1);
    expect(slicesOf(images, 'other-frame')).toEqual([]);
    expect(slicesOf(images, 'nan-probe')).toEqual([]);
  });

  test('a Probe shows in the axial, sagittal and coronal views on the slice through its point, and a Length and a label of one point only in their own plane', async () => {
    registerTools();
    const { imageIds, displaySetId, renderingEngine } = registerDisplaySet();
    const annotations = createAnnotations(imageIds);
    const panes: Array<Pane & { slice: number }> = [
      {
        name: 'axial images',
        orientation: OrientationAxis.ACQUISITION,
        axis: 2,
        slice: 2,
      },
      { name: 'axial', orientation: OrientationAxis.AXIAL, axis: 2, slice: 2 },
      {
        name: 'sagittal',
        orientation: OrientationAxis.SAGITTAL,
        axis: 0,
        slice: 20,
      },
      {
        name: 'coronal',
        orientation: OrientationAxis.CORONAL,
        axis: 1,
        slice: 30,
      },
    ];

    for (const [index, pane] of panes.entries()) {
      const viewport = await mountPane(
        renderingEngine,
        displaySetId,
        pane,
        index
      );
      const shown = await keptOnEachSlice(viewport, pane.axis, annotations);

      expect([pane.name, slicesOf(shown, 'probe')]).toEqual([
        pane.name,
        [pane.slice],
      ]);
      expect([pane.name, slicesOf(shown, 'length-2')]).toEqual([
        pane.name,
        pane.axis === 2 ? [2] : [],
      ]);
      expect([pane.name, slicesOf(shown, 'label')]).toEqual([
        pane.name,
        pane.axis === 2 ? [2] : [],
      ]);
    }
  });
});
