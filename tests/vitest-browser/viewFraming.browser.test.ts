import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  init,
  RenderingEngine,
  utilities,
  viewportProjection,
  type PlanarViewport,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import {
  createPlanarViewport,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';

const { OrientationAxis, RenderBackends, ViewportType } = Enums;

type Pane = PlanarViewport | VolumeViewport3D;

let engine: RenderingEngine | undefined;
let study: ReturnType<typeof createStudy> | undefined;
let ctx: PlanarViewportContext | undefined;
const elements: HTMLDivElement[] = [];

afterEach(() => {
  engine?.destroy();
  study?.dispose();
  ctx?.cleanup();
  cache.purgeCache();
  displaySetRegistry.clear?.();
  elements.splice(0).forEach((element) => element.remove());
  engine = study = ctx = undefined;
});

function addPane<T extends Pane>(
  viewportId: string,
  type: Enums.ViewportType,
  width: number,
  height: number
): T {
  const element = document.createElement('div');

  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({
    viewportId,
    type,
    element,
    defaultOptions: { orientation: OrientationAxis.AXIAL },
  });

  return engine.getViewport<T>(viewportId);
}

/**
 * Two planar and two 3D panes of one 20-phase dynamic volume: the left
 * pane of each kind on phase 10 and the right pane on phase 20.
 */
async function mountPhases() {
  init();
  engine = new RenderingEngine(`framing-${utilities.uuidv4()}`);
  study = createStudy();

  const { displaySetId } = study;
  const planar = [
    addPane<PlanarViewport>('planarLeft', ViewportType.PLANAR, 220, 220),
    addPane<PlanarViewport>('planarRight', ViewportType.PLANAR, 160, 110),
  ];
  const volume3D = [
    addPane<VolumeViewport3D>('volumeLeft', ViewportType.VOLUME_3D, 220, 220),
    addPane<VolumeViewport3D>('volumeRight', ViewportType.VOLUME_3D, 160, 110),
  ];

  for (const pane of planar) {
    await pane.setDisplaySets({
      displaySetId,
      options: {
        role: 'source',
        orientation: OrientationAxis.AXIAL,
        renderBackend: RenderBackends.GPU,
        textureMode: '3d',
      },
    });
    await pane.ensureVolume();
  }

  for (const pane of volume3D) {
    await pane.setDisplaySets({ displaySetId, options: { role: 'source' } });
  }

  for (const [left, right] of [planar, volume3D]) {
    left.setViewState({ dimensionGroupNumber: 10 });
    right.setViewState({ dimensionGroupNumber: 20 });
  }

  engine.render();

  return { planar, volume3D };
}

function phaseOf(pane: Pane): number | undefined {
  return pane.getViewState().dimensionGroupNumber;
}

function zoomOf(pane: Pane): number {
  return pane.getViewFraming({ zoom: true })?.zoom;
}

describe('A framing copied between two phases of one dynamic volume', () => {
  test('keeps the phase of a planar destination, for a whole framing and for a zoom', async () => {
    const {
      planar: [left, right],
    } = await mountPhases();

    left.setViewFraming({ zoom: 2, pan: [10, -5] });
    left.setViewState({ rotation: 30 });
    right.setViewState({ rotation: 90, flipHorizontal: true });

    const slice = right.getViewState().slice;

    right.setViewFraming(left.getViewFraming());

    expect(phaseOf(left)).toBe(10);
    expect(phaseOf(right)).toBe(20);
    expect(right.getViewReference().dimensionGroupNumber).toBe(20);
    expect(zoomOf(right)).toBeCloseTo(2, 6);
    expect(right.getViewFraming().rotation).toBeCloseTo(30, 6);
    expect(right.getViewState().slice).toEqual(slice);

    right.resetViewState({ resetDimensionGroup: false });
    right.setViewState({ rotation: 90, flipHorizontal: true });
    expect(zoomOf(right)).toBeCloseTo(1, 6);

    const zoom = left.getViewFraming({ zoom: true });

    expect(zoom).toEqual({ zoom: expect.closeTo(2, 6) });
    right.setViewFraming(zoom);

    const framing = right.getViewFraming();

    expect(phaseOf(right)).toBe(20);
    expect(framing.zoom).toBeCloseTo(2, 6);
    expect(framing.rotation).toBeCloseTo(90, 6);
    expect(framing.flipHorizontal).toBe(true);
    expect(right.getViewState().slice).toEqual(slice);
  });

  test('keeps the phase of a 3D destination, for a whole framing and for a zoom', async () => {
    const {
      volume3D: [left, right],
    } = await mountPhases();

    left.setViewFraming({ rotation: 30, zoom: 2 });
    expect(zoomOf(left)).toBeCloseTo(2, 4);
    expect(left.getViewFraming().rotation).toBeCloseTo(30, 4);

    right.setViewFraming({ rotation: 90 });

    const rightViewUp = right.getViewState().viewUp;
    const rightZoom = zoomOf(right);
    const zoom = left.getViewFraming({ zoom: true });

    expect(Object.keys(zoom)).toEqual(['zoom']);
    right.setViewFraming(zoom);

    expect(phaseOf(left)).toBe(10);
    expect(phaseOf(right)).toBe(20);
    expect(rightZoom).not.toBeCloseTo(2, 1);
    expect(zoomOf(right)).toBeCloseTo(2, 4);
    rightViewUp.forEach((value, axis) =>
      expect(right.getViewState().viewUp[axis]).toBeCloseTo(value, 6)
    );
    expect(right.getViewFraming().rotation).toBeCloseTo(90, 4);

    right.setViewFraming(left.getViewFraming());

    expect(phaseOf(left)).toBe(10);
    expect(phaseOf(right)).toBe(20);
    expect(right.getViewReference().dimensionGroupNumber).toBe(20);
    expect(zoomOf(right)).toBeCloseTo(2, 4);
    expect(right.getViewFraming().rotation).toBeCloseTo(30, 4);
    left
      .getViewState()
      .viewUp.forEach((value, axis) =>
        expect(right.getViewState().viewUp[axis]).toBeCloseTo(value, 6)
      );
  });
});

/** A planar pane of 512 by 512 pixels on a 256 by 256 image at 1 mm. */
async function mountImage(): Promise<PlanarViewport> {
  ctx = await createPlanarViewport({
    width: 512,
    height: 512,
    stack: {
      rows: 256,
      columns: 256,
      xSpacing: 1,
      ySpacing: 1,
      sliceCount: 3,
    },
  });

  return ctx.viewport;
}

/** A second planar pane of the same image, of `width` by `height` pixels. */
async function addImagePane(
  width = 300,
  height = 200
): Promise<PlanarViewport> {
  const element = document.createElement('div');

  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  document.body.appendChild(element);
  elements.push(element);
  ctx.renderingEngine.enableElement({
    viewportId: 'smallPane',
    type: ViewportType.PLANAR,
    element,
    defaultOptions: { orientation: OrientationAxis.ACQUISITION },
  });

  const pane = ctx.renderingEngine.getViewport<PlanarViewport>('smallPane');

  await pane.setDisplaySets({
    displaySetId: ctx.displaySetId,
    options: {
      initialImageIdIndex: 0,
      orientation: OrientationAxis.ACQUISITION,
      renderBackend: RenderBackends.GPU,
    },
  });
  await renderAndWait(element, pane);

  return pane;
}

/** A display area that shows its image area at another zoom on a wide pane. */
const AREA = {
  imageArea: [0.6, 0.3] as Types.Point2,
  imageCanvasPoint: {
    imagePoint: [0.25, 0.75] as Types.Point2,
    canvasPoint: [0.5, 0.5] as Types.Point2,
  },
};

/** The world point at the centre of the canvas of a pane. */
function centreOf(pane: PlanarViewport): Types.Point3 {
  const { clientWidth, clientHeight } = pane.element;

  return pane.canvasToWorld([clientWidth / 2, clientHeight / 2]);
}

function expectCloseTo(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
  tolerance: number
) {
  expect(actual.length).toBe(expected.length);
  Array.from(actual).forEach((value, index) =>
    expect(Math.abs(value - expected[index])).toBeLessThan(tolerance)
  );
}

describe('A framing of a 256 by 256 image at 1 mm', () => {
  test('copied from a 512 by 512 pane to a 300 by 200 pane keeps the world point at the centre', async () => {
    const source = await mountImage();
    const target = await addImagePane();

    source.setViewFraming({ zoom: 2, pan: [40, -20] });
    source.setViewState({ rotation: 30 });
    target.setViewFraming(source.getViewFraming());

    expectCloseTo(centreOf(target), centreOf(source), 0.01);
    expect(target.getViewFraming().zoom).toBeCloseTo(2, 6);
    expect(target.getViewFraming().rotation).toBeCloseTo(30, 6);
  });

  test('gives its pan in canvas pixels at zoom 1, in pixels of the canvas now and in millimetres', async () => {
    const viewport = await mountImage();

    viewport.setViewFraming({ zoom: 2, pan: [40, -20] });

    const framing = viewport.getViewFraming();
    const { metrics } = viewportProjection.get(viewport);

    expectCloseTo(framing.pan, [40, -20], 1e-6);
    expectCloseTo(metrics.canvasPan, [80, -40], 1e-6);
    expectCloseTo(viewport.getPan(), [80, -40], 1e-6);
    expectCloseTo(framing.worldPan, [20, -10], 1e-3);
    expect(metrics).not.toHaveProperty('pan');
    expect(metrics).not.toHaveProperty('rawPan');
  });

  test('restores a whole framing, applies a zoom changed in a spread, and keeps the pan of a spread where a patch of one key changes it', async () => {
    const viewport = await mountImage();

    viewport.setViewFraming({ zoom: 2, pan: [40, -20] });

    const frame = viewport.getViewFraming();

    // The zoom of a read is the vertical value of its scale, so a spread
    // whose zoom differs had its zoom changed, and the zoom wins.
    viewport.setViewFraming({ ...frame, zoom: 3 });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(3, 6);
    expectCloseTo(viewport.getViewFraming().pan, [40, -20], 1e-4);

    viewport.setViewFraming({ zoom: 3 });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(3, 6);

    viewport.setViewFraming(frame);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(2, 6);
    expectCloseTo(viewport.getViewFraming().pan, [40, -20], 1e-4);

    // A whole framing has worldPan, which wins over pan.
    viewport.setViewFraming({ ...frame, pan: [0, 0] });
    expectCloseTo(viewport.getViewFraming().pan, [40, -20], 1e-4);

    viewport.setViewFraming({ pan: [0, 0] });
    expectCloseTo(viewport.getViewFraming().pan, [0, 0], 1e-4);

    viewport.setViewFraming(frame);
    viewport.setViewFraming({ ...frame, worldPan: undefined, pan: [0, 0] });
    expectCloseTo(viewport.getViewFraming().pan, [0, 0], 1e-4);

    // Without the keys that win, a spread takes its zoom. A scale given as
    // undefined still counts, as the scale [1, 1].
    const { fitScale, scale, ...rest } = frame;

    viewport.setViewFraming({ ...rest, zoom: 3 });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(3, 6);

    viewport.setViewFraming({
      ...frame,
      fitScale: undefined,
      scale: undefined,
      zoom: 3,
    });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 6);
    expectCloseTo(fitScale, scale, 1e-6);
  });

  test('applies a zoom changed in a copy with the stretch, the scale mode, the display area, the rotation, the flips and the centre of the copy, on a pane of the same size and of another', async () => {
    const source = await mountImage();
    const other = await addImagePane(800, 400);
    const views: (() => void)[] = [
      () => source.setViewFraming({ scale: [4, 2], pan: [40, -20] }),
      () =>
        source.setViewState({
          scale: [4, 2],
          scaleMode: 'fitAspect',
          rotation: 90,
          flipVertical: true,
        }),
      () => {
        source.setViewState({ displayArea: AREA });
        source.setViewState({ scale: [2, 1] });
      },
    ];

    for (const setView of views) {
      source.resetViewState();
      setView();

      const frame = source.getViewFraming();
      const centre = centreOf(source);

      for (const pane of [source, other]) {
        pane.resetViewState();
        pane.setViewFraming({ ...frame, zoom: 3 });

        const framing = pane.getViewFraming();

        expect(framing.zoom).toBeCloseTo(3, 9);
        expect(framing.scale[0] / framing.scale[1]).toBeCloseTo(
          frame.scale[0] / frame.scale[1],
          9
        );
        expect(framing.scaleMode).toBe(frame.scaleMode);
        expect(framing.displayArea).toEqual(frame.displayArea);
        expect(framing.rotation).toBe(frame.rotation);
        expect(framing.flipHorizontal).toBe(frame.flipHorizontal);
        expect(framing.flipVertical).toBe(frame.flipVertical);
        expectCloseTo(centreOf(pane), centre, 1e-6);
      }
    }
  });

  test('restores an unchanged read as before, also through JSON and on a pane of another aspect ratio, where the same fit has another zoom', async () => {
    const source = await mountImage();
    const other = await addImagePane(800, 400);

    source.setViewState({ scale: [4, 2], scaleMode: 'fitAspect' });

    const stretched = source.getViewFraming();
    const stretchedState = source.getViewState();

    source.resetViewState();
    source.setViewFraming(JSON.parse(JSON.stringify(stretched)));
    expect(source.getViewState()).toEqual(stretchedState);

    // The fit of the stretched slice is another one on a wide pane: the
    // same scale against it is zoom 2 there, where the source shows zoom 1.
    other.setViewFraming(JSON.parse(JSON.stringify(stretched)));
    expect(stretched.zoom).toBeCloseTo(1, 9);
    expect(other.getViewFraming().zoom).toBeCloseTo(2, 9);
    expect(other.getViewState()).toMatchObject({
      scale: [4, 2],
      scaleMode: 'fitAspect',
    });

    source.resetViewState();
    source.setViewState({ displayArea: AREA });

    const area = source.getViewFraming();

    other.resetViewState();
    other.setViewFraming(area);
    expect(area.zoom).toBeCloseTo(1 / 0.6, 9);
    expect(other.getViewFraming().zoom).toBeCloseTo(1 / 0.3, 9);
    expect(other.getViewState().displayArea).toEqual(AREA);
  });

  test('takes the zoom of a patch whose zoom and scale disagree, and its scale only for the ratio of the two axes', async () => {
    const viewport = await mountImage();

    viewport.setViewFraming({ zoom: 2, scale: [1.5, 3] });
    expectCloseTo(viewport.getViewFraming().scale, [1, 2], 1e-9);

    viewport.setViewFraming({ scale: [4, 2] });

    const frame = viewport.getViewFraming();

    viewport.setViewFraming({ ...frame, scale: [3, 3] });
    expectCloseTo(viewport.getViewFraming().scale, [2, 2], 1e-9);
  });

  test('restores a stretched view, a display area and a zoom about a canvas point', async () => {
    const viewport = await mountImage();
    const probe: Types.Point2 = [100, 150];

    viewport.setViewFraming({ scale: [2, 1], pan: [10, 5] });

    const stretched = viewport.getViewFraming();
    const stretchedPoint = viewport.canvasToWorld(probe);

    expectCloseTo(stretched.scale, [2, 1], 1e-6);
    viewport.resetViewState();
    viewport.setViewFraming(stretched);
    expectCloseTo(viewport.getViewFraming().scale, [2, 1], 1e-6);
    expectCloseTo(viewport.canvasToWorld(probe), stretchedPoint, 1e-3);

    viewport.resetViewState();
    viewport.setViewState({
      displayArea: {
        imageArea: [0.5, 0.5],
        imageCanvasPoint: { imagePoint: [0.25, 0.75], canvasPoint: [0.5, 0.5] },
      },
    });

    const area = viewport.getViewFraming();
    const areaPoint = viewport.canvasToWorld(probe);

    viewport.resetViewState();
    viewport.setViewFraming(area);
    expect(viewport.getViewState().displayArea).toEqual(area.displayArea);
    expectCloseTo(viewport.canvasToWorld(probe), areaPoint, 1e-3);

    viewport.resetViewState();

    const underAnchor = viewport.canvasToWorld(probe);

    viewport.setViewFraming({ zoom: 2 }, { anchorCanvas: probe });
    expectCloseTo(viewport.canvasToWorld(probe), underAnchor, 1e-3);

    const anchored = viewport.getViewFraming();
    const anchoredCorner = viewport.canvasToWorld([400, 300]);

    viewport.resetViewState();
    viewport.setViewFraming(anchored);
    expectCloseTo(viewport.canvasToWorld([400, 300]), anchoredCorner, 1e-3);
  });

  test('written while the pane has no size, is shown when the pane gets another size', async () => {
    const source = await mountImage();
    const target = await addImagePane();

    source.setViewFraming({ zoom: 2, pan: [40, -20] });
    target.element.style.width = '0px';
    target.setViewFraming(source.getViewFraming());
    target.element.style.width = '400px';
    target.element.style.height = '250px';
    ctx.renderingEngine.resize(true, true);

    expectCloseTo(centreOf(target), centreOf(source), 0.01);
    expect(target.getViewFraming().zoom).toBeCloseTo(2, 6);
  });

  test('is calculated by withFraming without a change of the viewport', async () => {
    const viewport = await mountImage();

    viewport.setViewFraming({ zoom: 2, pan: [40, -20] });

    const viewState = viewport.getViewState();
    const framing = viewport.getViewFraming();
    const next = viewportProjection.withFraming(viewport, { zoom: 4 });

    expectCloseTo(next.scale as Types.Point2, [4, 4], 1e-6);
    expect(viewport.getViewState()).toEqual(viewState);
    expect(viewport.getViewFraming()).toEqual(framing);
  });
});

describe('A viewport that shows nothing', () => {
  test('reads and writes a framing without an error, and has no world pan', async () => {
    ctx = await createPlanarViewport({ skipDisplaySets: true });

    const { viewport } = ctx;

    expect(() => viewport.getViewFraming()).not.toThrow();
    expect(viewport.getViewFraming()?.worldPan).toBeUndefined();
    expect(() => viewport.setViewFraming({ zoom: 2 })).not.toThrow();
  });
});
