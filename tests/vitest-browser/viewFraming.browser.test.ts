import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  init,
  RenderingEngine,
  utilities,
  type PlanarViewport,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';

const { OrientationAxis, RenderBackends, ViewportType } = Enums;

type Pane = PlanarViewport | VolumeViewport3D;

let engine: RenderingEngine | undefined;
let study: ReturnType<typeof createStudy> | undefined;
const elements: HTMLDivElement[] = [];

afterEach(() => {
  engine?.destroy();
  study?.dispose();
  cache.purgeCache();
  displaySetRegistry.clear?.();
  elements.splice(0).forEach((element) => element.remove());
  engine = study = undefined;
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

    left.setViewFraming({ rotation: 30 });
    left.setViewFraming({ zoom: 2 });
    expect(zoomOf(left)).toBeCloseTo(2, 4);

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
