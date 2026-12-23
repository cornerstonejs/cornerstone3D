import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  RenderingEngine,
  setRenderBackend,
  volumeLoader,
  type IImageVolume,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';

// An application replaces a series under one volume id: it removes the volume,
// makes the next one, shows it, and destroys the old object only then. The
// textures are kept by volume id, so that call took those of the new volume,
// and its pane was black from the next scroll on (review finding 119).

const { OrientationAxis, RenderBackends, ViewportType } = Enums;
const VOLUME_ID = 'volumeIdReuse:shared';
const SLICES = 24;
const SIZE = 200;
const OLD_GREY = 230;
/** The grey of a slice of the new series. None is that of the old one. */
const grey = (slice: number) => 40 + 6 * slice;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let engine: RenderingEngine;
let element: HTMLDivElement;
let stacks: HeldImageStack[];
let errors: string[];

const onError = (event: ErrorEvent) => {
  errors.push(event.message);
  event.preventDefault();
};

beforeEach(() => {
  init();
  // A software rasterizer draws planar panes on the CPU by default.
  setRenderBackend(RenderBackends.GPU);
  volumeLoader.registerVolumeLoader(
    'volumeIdReuse',
    cornerstoneStreamingImageVolumeLoader
  );
  errors = [];
  window.addEventListener('error', onError);
  stacks = [() => OLD_GREY, grey].map((value, index) =>
    registerHeldImageStack({
      name: `series${index}`,
      sliceCount: SLICES,
      value,
    })
  );
  element = document.createElement('div');
  element.style.cssText = `width:${SIZE}px;height:${SIZE}px;position:relative`;
  document.body.appendChild(element);
  engine = new RenderingEngine('volumeIdReuse');
});

afterEach(() => {
  engine.destroy();
  window.removeEventListener('error', onError);
  setRenderBackend(RenderBackends.Auto);
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element.remove();
});

async function createVolume({ imageIds }: HeldImageStack) {
  const volume = (await volumeLoader.createAndCacheVolume(VOLUME_ID, {
    imageIds,
  })) as IImageVolume & { load(callback?: () => void): void };

  await new Promise<void>((resolve) => volume.load(() => resolve()));

  return volume;
}

/** Shows the new volume while the old object of its id still lives. */
async function replaceSeries(type: Enums.ViewportType, options = {}) {
  const [first, second] = stacks;
  const old = await createVolume(first);

  cache.removeVolumeLoadObject(VOLUME_ID);

  const fresh = await createVolume(second);

  expect(fresh).not.toBe(old);
  expect(cache.getVolume(VOLUME_ID)).toBe(fresh);
  displaySetRegistry.add('shared', {
    imageIds: second.imageIds,
    volumeId: VOLUME_ID,
  });
  engine.enableElement({ viewportId: 'pane', type, element });

  const viewport = engine.getViewport<PlanarViewport>('pane');

  await viewport.setDisplaySets({ displaySetId: 'shared', options });
  await wait(200);

  return { old, fresh, viewport };
}

test('a pane on a 3D texture keeps the new volume of an id when the old one is destroyed', async () => {
  const { old, fresh, viewport } = await replaceSeries(ViewportType.PLANAR, {
    orientation: OrientationAxis.SAGITTAL,
    textureMode: '3d',
    appearance: { voiRange: { lower: 0, upper: 255 } },
  });
  /** The grey of some slices, each at its place across the sagittal pane. */
  const slicesOnScreen = () =>
    [8, 12, 16].map((slice) => {
      const [x, y] = viewport.worldToCanvas([16, 16, slice]);

      return greyAt(viewport, x / SIZE, y / SIZE);
    });
  const expectNewVolume = (step: string) =>
    slicesOnScreen().forEach((shown, index) =>
      expect(
        Math.abs(shown - grey([8, 12, 16][index])),
        `${step}: ${shown}`
      ).toBeLessThan(6)
    );

  expectNewVolume('opened');
  old.destroy();

  const steps: Record<string, () => void> = {
    'a draw': () => viewport.render(),
    'a scroll': () => viewport.scroll(2),
    'a zoom': () => viewport.setZoom(1.3),
    'a window and back': () => {
      viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 99 } });
      viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 255 } });
    },
  };

  for (const [name, act] of Object.entries(steps)) {
    act();
    viewport.render();
    await wait(150);
    expectNewVolume(name);
  }
  expect(errors).toEqual([]);
  // The voxels are untouched too.
  expect(fresh.voxelManager.getAtIJK(5, 5, 5)).toBe(grey(5));
});

test('a 3D view keeps the new volume of an id when the old one is destroyed', async () => {
  const { old, viewport } = await replaceSeries(ViewportType.VOLUME_3D);
  const view = viewport as unknown as {
    render(): void;
    setZoom(zoom: number): void;
  };
  const points = [0.35, 0.5, 0.65];
  const picture = () =>
    points.flatMap((y) => points.map((x) => greyAt(viewport, x, y)));
  const draw = async (zoom: number) => {
    view.setZoom(zoom);
    view.render();
    await wait(200);

    return picture();
  };
  const before = [await draw(1.5), await draw(1)];

  expect(Math.max(...before[0])).toBeGreaterThan(0);
  old.destroy();
  expect([await draw(1.5), await draw(1)]).toEqual(before);
  expect(errors).toEqual([]);
});
