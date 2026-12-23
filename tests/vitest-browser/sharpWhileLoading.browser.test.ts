import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  getConfiguration,
  imageLoadPoolManager,
  imageLoader,
  init as initCore,
  RenderingEngine,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';
import { wait } from './harness/wait';

// The picture of a view that nobody moves, while the rest of its series arrives.
// A linear slice is drawn once more, exactly, when the view rests: the frames that
// arrive neither put that off nor bring the coarser picture back.

const { Events, OrientationAxis, RenderBackends, RequestType, ViewportType } =
  Enums;
const { AXIAL, SAGITTAL } = OrientationAxis;
const SIZE = 256;
const SLICES = 60;
/** The slices that are there when the view starts to rest. */
const LOADED = 24;
/** The image that gives a series without a stored window its default one. */
const MIDDLE = SLICES / 2;
const VOLUME_ID = 'sharpWhileLoading:ct';
const THROTTLE_MS = 5000;
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };

let stack: HeldImageStack;
let engine: RenderingEngine;
let element: HTMLDivElement;
let viewport: PlanarViewport;

beforeEach(() => {
  initCore();
  imageLoadPoolManager.setMaxSimultaneousRequests(RequestType.Prefetch, 100);
  volumeLoader.registerVolumeLoader(
    'sharpWhileLoading',
    cornerstoneStreamingImageVolumeLoader
  );
  stack = registerHeldImageStack({
    name: 'ct',
    sliceCount: SLICES,
    // Edges that a picture enlarged from the voxels blurs or moves.
    value: (slice, column, row) => ((column + row + slice) % 8 < 4 ? 40 : 220),
  });
  displaySetRegistry.add('ct', {
    imageIds: stack.imageIds,
    volumeId: VOLUME_ID,
  });
  engine = new RenderingEngine('sharp-engine');
  element = document.createElement('div');
  element.style.cssText = `width:${SIZE}px;height:${SIZE}px`;
  document.body.appendChild(element);
});

afterEach(() => {
  engine.destroy();
  element.remove();
  setThrottle(THROTTLE_MS);
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
});

/** How often the CPU draws a plane across the slices while they arrive. */
function setThrottle(ms: number) {
  getConfiguration().rendering.planar.cpuVolume.volumeModifiedThrottleMs = ms;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

const tilted = (angle: number) => ({
  viewPlaneNormal: [Math.sin(angle), 0, -Math.cos(angle)] as [
    number,
    number,
    number,
  ],
  viewUp: [0, -1, 0] as [number, number, number],
});

/** Mounts the series of which only the first slices are there. */
async function mount(
  renderBackend: Enums.RenderBackends,
  orientation: Enums.OrientationAxis | ReturnType<typeof tilted>,
  slab?: Pick<Types.PlanarDisplaySetAppearance, 'slabThickness' | 'blendMode'>
) {
  stack.hold(...range(LOADED, SLICES).filter((slice) => slice !== MIDDLE));
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.PLANAR,
    element,
  });
  viewport = engine.getViewport('pane');
  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: {
      orientation: AXIAL,
      renderBackend,
      appearance: { voiRange: { lower: 80, upper: 180 }, ...slab },
    },
  });
  await expect
    .poll(() => stack.imageIds.filter((id) => cache.isLoaded(id)).length)
    .toBe(LOADED + 1);
  viewport.setViewState({
    orientation,
    slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, 10] },
  });
  viewport.setZoom(orientation === SAGITTAL ? 1.7 : 3.3);
  viewport.render();
}

const isLoading = () => cache.getVolume(VOLUME_ID).loadStatus.loading;

function picture(): Uint8ClampedArray {
  const source = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = source.width;
  copy.height = source.height;

  const context = copy.getContext('2d');

  context.drawImage(source, 0, 0);

  return context.getImageData(0, 0, copy.width, copy.height).data;
}

/**
 * The pixels of the slices that were there from the start, in which two pictures
 * differ by more than a level of rounding.
 */
function differences(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;

  for (let index = 0; index < a.length; index += 4) {
    const pixel = index / 4;
    const world = viewport.canvasToWorld([
      (pixel % SIZE) + 0.5,
      Math.floor(pixel / SIZE) + 0.5,
    ]);

    if (world[2] < LOADED - 2 && Math.abs(a[index] - b[index]) > 2) {
      count++;
    }
  }

  return count;
}

/** Lets one more slice arrive every few milliseconds, as a load does. */
async function stream(slices: number[], pause = 12) {
  for (const slice of slices) {
    stack.release(slice);
    await sleep(pause);
  }
}

async function finishLoad() {
  stack.release(...range(LOADED, SLICES));
  await expect.poll(isLoading).toBe(false);
  // The last draw of the load, the rest of the view and its exact picture.
  await wait(400);
}

/** A slab that reads the slices 5 to 15, which are there. */
const slab = {
  // Thin enough that its maximum still shows the dark parts of the pattern.
  slabThickness: 2,
  blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
};
const views = [
  ['CPU', 'axial', AXIAL, undefined],
  ['CPU', 'oblique', tilted(0.2), undefined],
  ['CPU', 'oblique slab', tilted(0.2), slab],
  ['GPU', 'axial', AXIAL, undefined],
  ['GPU', 'oblique', tilted(0.2), undefined],
  ['GPU', 'oblique slab', tilted(0.2), slab],
] as const;

describe('a view at rest whose slices are there', () => {
  test.each(views)(
    'is sharp long before the series has loaded (%s, %s)',
    async (backend, _name, orientation, appearance) => {
      await mount(RenderBackends[backend], orientation, appearance);
      await stream(range(LOADED, SLICES - 6));

      const whileLoading = picture();

      expect(isLoading()).toBe(true);
      await finishLoad();
      expect(differences(whileLoading, picture())).toBe(0);
    }
  );

  test.each(views)(
    'draws nothing for the slices of other planes (%s, %s)',
    async (backend, _name, orientation, appearance) => {
      await mount(RenderBackends[backend], orientation, appearance);
      await wait(400);

      let draws = 0;

      element.addEventListener(Events.IMAGE_RENDERED, () => draws++);
      await stream(range(LOADED, SLICES - 6));
      expect(isLoading()).toBe(true);
      expect(draws).toBe(0);
    }
  );

  test('samples the plane of the next scroll from the slices that arrived', async () => {
    await mount(RenderBackends.CPU, AXIAL);
    await wait(300);
    await stream(range(LOADED, LOADED + 10));
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, LOADED + 5] },
    });
    viewport.render();
    await wait(300);

    const whileLoading = picture();

    expect(isLoading()).toBe(true);
    await finishLoad();
    expect(whileLoading).toEqual(picture());
  });
});

describe('a view at rest across the slices that arrive', () => {
  // Every frame of the pane after the first sharp one, the end of the load too.
  test.each([
    ['CPU', 'sagittal', SAGITTAL, 60],
    ['CPU, each slice at once', 'sagittal', SAGITTAL, 0],
    ['GPU', 'oblique', tilted(0.9), 5000],
  ] as const)(
    'stays sharp in each frame (%s, %s)',
    async (name, _view, orientation, throttleMs) => {
      setThrottle(throttleMs);
      await mount(
        name.startsWith('CPU') ? RenderBackends.CPU : RenderBackends.GPU,
        orientation
      );

      const frames: Array<{ pixels: Uint8ClampedArray; arrived: number }> = [];
      const arrives = range(LOADED, SLICES - 4);
      const record = () => {
        const arrived = arrives.filter((slice) =>
          cache.isLoaded(stack.imageIds[slice])
        ).length;

        frames.push({ pixels: picture(), arrived });
      };

      element.addEventListener(Events.IMAGE_RENDERED, record);
      await stream(arrives, 24);
      expect(isLoading()).toBe(true);
      await finishLoad();
      element.removeEventListener(Events.IMAGE_RENDERED, record);

      const exact = picture();
      const wrong = frames.map(({ pixels }) => differences(pixels, exact));
      const first = wrong.indexOf(0);
      const sharp = wrong.slice(first);

      // The view can start coarse, for longer on a busy machine. The slices do
      // not put the sharp frame off: it comes long before the last of them.
      expect(first).toBeGreaterThanOrEqual(0);
      expect(frames[first].arrived).toBeLessThan(arrives.length / 2);
      expect(sharp.length).toBeGreaterThan(1);
      expect(sharp).toEqual(sharp.map(() => 0));
    }
  );

  test.each(['CPU', 'GPU'] as const)(
    'fills in as they come, not at the end of the load (%s, sagittal)',
    async (backend) => {
      await mount(RenderBackends[backend], SAGITTAL);
      viewport.setZoom(0.5);
      viewport.render();
      await wait(300);

      const shows = (slice: number) => {
        const pixels = picture();
        const [, row] = viewport.worldToCanvas([16, 16, slice]);

        return Array.from(
          { length: SIZE },
          (_, column) => pixels[4 * (Math.floor(row) * SIZE + column)]
        ).some((grey) => grey > 200);
      };

      expect([shows(10), shows(LOADED + 10)]).toEqual([true, false]);
      await stream(range(LOADED, LOADED + 14));
      await expect.poll(() => shows(LOADED + 10), { timeout: 700 }).toBe(true);
      expect(shows(SLICES - 5)).toBe(false);
      expect(isLoading()).toBe(true);
    }
  );

  test('shows the slices that arrive (GPU, oblique)', async () => {
    await mount(RenderBackends.GPU, tilted(0.9));
    await wait(300);
    await stream(range(LOADED, SLICES - 4));
    await wait(300);

    const whileLoading = picture();

    expect(isLoading()).toBe(true);
    await finishLoad();

    const exact = picture();
    const changed = whileLoading.filter(
      (grey, index) => Math.abs(grey - exact[index]) > 2
    );

    // Only the last four slices are missing, which this plane hardly meets.
    expect(changed.length / exact.length).toBeLessThan(0.02);
  });
});
