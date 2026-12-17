import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl, waitForRenderSettled } from '../utils/index';
import {
  compareViewportPixels,
  countContentPixels,
  readViewportPixels,
  type ViewportPixels,
} from '../utils/viewportPixels';

const EXAMPLE = 'genericSliceFirst';
const ENGINE_ID = 'myRenderingEngine';
const CORONAL_VIEWPORT_ID = 'FUSION_CORONAL';
/** The coronal fusion viewport is the third viewport of the example. */
const CORONAL_VIEWPORT_INDEX = 2;
const CT_DATA_ID = 'slice-first:ct';
const PT_DATA_ID = 'slice-first:pt';
const CT_VOLUME_ID = 'cornerstoneStreamingImageVolume:SLICE_FIRST_CT';
const PT_VOLUME_ID = 'cornerstoneStreamingImageVolume:SLICE_FIRST_PT';
/**
 * The draw path of a render plan layer, `slot-surface`: the slot of
 * `registerRenderBackend()` that draws it (`frame` while
 * `getCurrentMode(displaySetId)` is `stack`, `gpuVolume` for `reslice:
 * 'texture3d'`, else `cpu`) and `gpu` for `draw: 'webgl'` or `cpu` for
 * `'canvas'`. This one is a GPU volume slice.
 */
const GPU_VOLUME_MODE = 'gpuVolume-gpu';
/** The draw path of a slice read on the CPU and drawn by WebGL. */
const SAMPLED_MODE = 'cpu-gpu';
const MAX_GREY_DIFFERENCE = 3;
/** The part of the canvas that must be content, not background. */
const MIN_CONTENT_FRACTION = 0.05;
/**
 * A frame shows the picture of a stop when it differs from it in at most this
 * many pixels by more than FRAME_TOLERANCE grey levels.
 */
const FRAME_PIXEL_TOLERANCE = 20;
const FRAME_TOLERANCE = 8;
/**
 * The part of the canvas where a PT drawn by the sampled path may differ from
 * the PT of the GPU volume path, at the edges of its field of view. A CT that
 * is hidden behind the PT changes about half of the canvas.
 */
const MAX_PATH_EDGE_FRACTION = 0.01;
const STOPS = [10, 40, 300, 10];
/**
 * The thickest slab, in mm, that automatic texture selection computes on the CPU
 * (`rendering.planar.cpuSlab.maxThicknessMm`, default 10). A thicker slab
 * takes the GPU volume path.
 */
const CPU_SLAB_MAX_THICKNESS_MM = 10;
/**
 * How far a slab computed on the CPU may be from the slab of the 3D texture
 * of the same view: at most SLAB_PIXEL_FRACTION of the canvas may differ by
 * more than SLAB_TOLERANCE grey levels. The CPU takes one sample per voxel
 * along the normal, on the voxel centres; the 3D texture samples half the
 * smallest voxel spacing apart, between two voxels, so a thin bright
 * structure can be a little brighter on the CPU; the steep colours of the PT
 * show it most.
 * Measured on the fusion canvas: 1.2 % of the pixels for the 10 mm maximum
 * and 1.7 % for the 10 mm average differ by more than 16 levels.
 */
const SLAB_TOLERANCE = 16;
const SLAB_PIXEL_FRACTION = 0.025;
/**
 * The part of the canvas where a frame of a step to a slab computed on the
 * CPU may differ by more than SLAB_TOLERANCE grey levels from the picture of
 * that slab. The CPU draws the slab of the voxel grid at once, enlarged by the
 * filtering of the 2D texture, and CPU_SLICE_REST_DELAY_MS (100 ms) after the
 * view rests samples a maximum or minimum slab again on the screen grid, the
 * picture of the stop. The maximum of the filtered voxels and the filtered
 * maximum differ most where the steep colours of the PT change: 3.5 % of the
 * fusion canvas, measured.
 */
const VOXEL_GRID_SLAB_PIXEL_FRACTION = 0.05;
const LOAD_TIMEOUT_MS = 180000;
const SWITCH_TIMEOUT_MS = 20000;

type TestViewport = {
  getActors: () => Array<{
    referencedId?: string;
    displaySetId?: string;
  }>;
  getRenderPlan: () => Array<{
    displaySetId: string;
    reslice: string;
    draw: string;
  }>;
  getCurrentMode: (displaySetId?: string) => string;
  setDisplaySetAppearance: (
    displaySetId: string,
    props: { slabThickness?: number; blendMode?: number }
  ) => void;
  render: () => void;
};

type FrameRecorder = {
  frames: Uint8ClampedArray[];
  marks: number[];
  running: boolean;
};

type TestWindow = typeof window & {
  cornerstone: {
    getRenderingEngine: (id: string) => {
      getViewport: (viewportId: string) => TestViewport | undefined;
    };
    setTextureMode: (mode: 'auto' | '3d') => void;
    cache: {
      getVolume: (
        volumeId: string
      ) => { loadStatus?: { loaded?: boolean } } | undefined;
    };
    ImageVolume: { textureBytesUsed: number };
    Enums: { BlendModes: Record<string, number> };
  };
  slabRecorder?: FrameRecorder;
};

/**
 * Opens the example with automatic texture selection set by the URL and waits until both
 * volumes have loaded and the coronal viewport draws the CT and the PT.
 */
async function openExample(page: Page, mode: 'auto' | '3d'): Promise<void> {
  const url = createExampleUrl(EXAMPLE + '.html');

  url.searchParams.set('textureMode', mode);

  await page.goto(url.toString());
  await page.waitForSelector('.slice-first-viewport canvas', {
    timeout: 30000,
  });
  await page.waitForFunction(
    ({ engineId, viewportId, volumeIds }) => {
      const { cornerstone } = window as TestWindow;
      const viewport = cornerstone
        ?.getRenderingEngine(engineId)
        ?.getViewport(viewportId);

      return (
        (viewport?.getActors().length ?? 0) >= 2 &&
        volumeIds.every(
          (volumeId) =>
            cornerstone.cache.getVolume(volumeId)?.loadStatus?.loaded === true
        )
      );
    },
    {
      engineId: ENGINE_ID,
      viewportId: CORONAL_VIEWPORT_ID,
      volumeIds: [CT_VOLUME_ID, PT_VOLUME_ID],
    },
    { timeout: LOAD_TIMEOUT_MS }
  );
  await expectCoronalModes(
    page,
    mode === 'auto' ? SAMPLED_MODE : GPU_VOLUME_MODE
  );
  await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });
}

/** The draw paths of the CT and the PT actor of the coronal viewport. */
function getCoronalModes(page: Page): Promise<string[]> {
  return page.evaluate(
    ({ engineId, viewportId, volumeIds }) => {
      const viewport = (window as TestWindow).cornerstone
        .getRenderingEngine(engineId)
        ?.getViewport(viewportId);
      const actors = viewport?.getActors() ?? [];
      const plan = viewport?.getRenderPlan() ?? [];

      return volumeIds.map((volumeId) => {
        const entry = actors.find((actor) => actor.referencedId === volumeId);
        const layer = plan.find(
          (planLayer) => planLayer.displaySetId === entry?.displaySetId
        );

        return layer
          ? `${viewport.getCurrentMode(layer.displaySetId) === 'stack' ? 'frame' : layer.reslice === 'texture3d' ? 'gpuVolume' : 'cpu'}-${layer.draw === 'canvas' ? 'cpu' : 'gpu'}`
          : 'missing';
      });
    },
    {
      engineId: ENGINE_ID,
      viewportId: CORONAL_VIEWPORT_ID,
      volumeIds: [CT_VOLUME_ID, PT_VOLUME_ID],
    }
  );
}

/**
 * Waits until the CT and the PT of the coronal viewport use the draw path,
 * or the CT the first and the PT the second.
 */
async function expectCoronalModes(
  page: Page,
  renderMode: string,
  ptRenderMode = renderMode
): Promise<void> {
  await expect
    .poll(() => getCoronalModes(page), { timeout: SWITCH_TIMEOUT_MS })
    .toEqual([renderMode, ptRenderMode]);
}

/**
 * Sets the slab of both display sets of the coronal viewport, as the slab
 * controls of the example do: a thickness of 0 with composite is no slab.
 */
async function setCoronalSlab(
  page: Page,
  slabThickness: number,
  blendModeName: string,
  displaySetIds = [CT_DATA_ID, PT_DATA_ID]
): Promise<void> {
  await page.evaluate(
    ({ engineId, viewportId, displaySetIds, slabThickness, blendModeName }) => {
      const { cornerstone } = window as TestWindow;
      const viewport = cornerstone
        .getRenderingEngine(engineId)
        .getViewport(viewportId);

      for (const displaySetId of displaySetIds) {
        viewport?.setDisplaySetAppearance(displaySetId, {
          slabThickness,
          blendMode: cornerstone.Enums.BlendModes[blendModeName],
        });
      }

      viewport?.render();
    },
    {
      engineId: ENGINE_ID,
      viewportId: CORONAL_VIEWPORT_ID,
      displaySetIds,
      slabThickness,
      blendModeName,
    }
  );
}

/** Sets a MIP slab and waits until the coronal viewport draws it. */
async function setMip(
  page: Page,
  slabThickness: number,
  renderMode: string
): Promise<void> {
  await setCoronalSlab(page, slabThickness, 'MAXIMUM_INTENSITY_BLEND');
  await expectCoronalModes(page, renderMode);
  await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });
}

/** Turns the slab off and waits until the coronal viewport draws it. */
async function setSlabOff(page: Page, renderMode: string): Promise<void> {
  await setCoronalSlab(page, 0, 'COMPOSITE');
  await expectCoronalModes(page, renderMode);
  await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });
}

/** Switches automatic texture selection and waits for the render mode of the coronal viewport. */
async function switchTextureMode(
  page: Page,
  mode: 'auto' | '3d',
  renderMode: string
): Promise<void> {
  await page.evaluate((value) => {
    (window as TestWindow).cornerstone.setTextureMode(value);
  }, mode);
  await expectCoronalModes(page, renderMode);
  await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });
}

function readCoronal(page: Page): Promise<ViewportPixels> {
  return readViewportPixels(page, CORONAL_VIEWPORT_INDEX, { stableMs: 500 });
}

function getTextureBytesUsed(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as TestWindow).cornerstone.ImageVolume.textureBytesUsed
  );
}

/** Checks that a picture shows content, so blank canvases do not compare equal. */
function expectContent(picture: ViewportPixels, label: string): void {
  expect(
    countContentPixels(picture),
    `${label}: pixels that are not background, of ${picture.width * picture.height}`
  ).toBeGreaterThanOrEqual(
    picture.width * picture.height * MIN_CONTENT_FRACTION
  );
}

/** Checks that two pictures are the same within MAX_GREY_DIFFERENCE. */
function expectSamePicture(
  first: ViewportPixels,
  second: ViewportPixels,
  label: string
): void {
  const difference = compareViewportPixels(first, second);

  expect(difference.sameSize, `${label}: canvas size`).toBe(true);
  expect(
    difference.maxDifference,
    `${label}: largest difference (${difference.differingPixels} pixels differ)`
  ).toBeLessThanOrEqual(MAX_GREY_DIFFERENCE);
}

/** The number of pixels where R, G or B differ by more than `tolerance`. */
function countPixelsDifferingBy(
  first: ViewportPixels,
  second: ViewportPixels,
  tolerance: number
): number {
  let pixels = 0;

  for (let offset = 0; offset < first.data.length; offset += 4) {
    if (
      Math.abs(first.data[offset] - second.data[offset]) > tolerance ||
      Math.abs(first.data[offset + 1] - second.data[offset + 1]) > tolerance ||
      Math.abs(first.data[offset + 2] - second.data[offset + 2]) > tolerance
    ) {
      pixels++;
    }
  }

  return pixels;
}

/**
 * Starts to keep every frame of the coronal canvas that differs from the
 * frame before it, read once per animation frame.
 */
async function startFrameRecorder(page: Page): Promise<void> {
  await page.evaluate((viewportIndex) => {
    const testWindow = window as TestWindow;
    const recorder: FrameRecorder = { frames: [], marks: [], running: true };
    const scratch = document.createElement('canvas');
    const context = scratch.getContext('2d', { willReadFrequently: true });
    const read = () => {
      const element = document.querySelectorAll('[data-viewport-uid]')[
        viewportIndex
      ] as HTMLElement;
      const canvas =
        (element.querySelector(
          'canvas:not([style*="display: none"])'
        ) as HTMLCanvasElement | null) ??
        (element.querySelector('canvas') as HTMLCanvasElement);

      scratch.width = canvas.width;
      scratch.height = canvas.height;
      context.drawImage(canvas, 0, 0);

      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const sameAsLast = (frame: Uint8ClampedArray) => {
      const last = recorder.frames[recorder.frames.length - 1];

      if (!last || last.length !== frame.length) {
        return false;
      }

      for (let i = 0; i < frame.length; i++) {
        if (last[i] !== frame[i]) {
          return false;
        }
      }

      return true;
    };
    const tick = () => {
      if (!recorder.running) {
        return;
      }

      const frame = read();

      if (!sameAsLast(frame)) {
        recorder.frames.push(frame);
      }

      requestAnimationFrame(tick);
    };

    testWindow.slabRecorder = recorder;
    recorder.frames.push(read());
    requestAnimationFrame(tick);
  }, CORONAL_VIEWPORT_INDEX);
}

/** Marks the last kept frame as the picture of a stop. */
async function markStop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const recorder = (window as TestWindow).slabRecorder;

    recorder.marks.push(recorder.frames.length - 1);
  });
}

/**
 * Stops the recorder and returns, for each step between two stops, the
 * frames that show neither the picture of the stop before nor the one of the
 * stop after: frames that differ from both in more than FRAME_PIXEL_TOLERANCE
 * pixels by more than FRAME_TOLERANCE grey levels, or by the limits that
 * `stepTolerances` gives for a step. A step to a slab computed on the CPU has
 * the limits of SLAB_TOLERANCE and VOXEL_GRID_SLAB_PIXEL_FRACTION, since its
 * frames before the last one may show the slab of the voxel grid.
 */
async function stopFrameRecorder(
  page: Page,
  stepTolerances: Record<
    number,
    { pixelTolerance: number; tolerance: number }
  > = {}
): Promise<Array<{ step: number; frames: number; intermediate: string[] }>> {
  return page.evaluate(
    ({ pixelTolerance, tolerance, stepTolerances }) => {
      const recorder = (window as TestWindow).slabRecorder;

      recorder.running = false;

      const countDiffering = (
        a: Uint8ClampedArray,
        b: Uint8ClampedArray,
        limit: number
      ) => {
        if (a.length !== b.length) {
          return Infinity;
        }

        let pixels = 0;

        for (let i = 0; i < a.length; i += 4) {
          if (
            Math.abs(a[i] - b[i]) > limit ||
            Math.abs(a[i + 1] - b[i + 1]) > limit ||
            Math.abs(a[i + 2] - b[i + 2]) > limit
          ) {
            pixels++;
          }
        }

        return pixels;
      };
      const { frames, marks } = recorder;

      return marks.slice(1).map((mark, index) => {
        const start = marks[index];
        const limits = stepTolerances[index] ?? { pixelTolerance, tolerance };
        const intermediate: string[] = [];

        for (let i = start + 1; i < mark; i++) {
          const fromStart = countDiffering(
            frames[i],
            frames[start],
            limits.tolerance
          );
          const fromStop = countDiffering(
            frames[i],
            frames[mark],
            limits.tolerance
          );

          if (
            fromStart > limits.pixelTolerance &&
            fromStop > limits.pixelTolerance
          ) {
            intermediate.push(
              `frame ${i - start}: ${fromStart} pixels from the stop before and ${fromStop} from the stop after differ by more than ${limits.tolerance} levels (at most ${Math.floor(limits.pixelTolerance)})`
            );
          }
        }

        return { step: index, frames: mark - start, intermediate };
      });
    },
    {
      pixelTolerance: FRAME_PIXEL_TOLERANCE,
      tolerance: FRAME_TOLERANCE,
      stepTolerances,
    }
  );
}

/**
 * Checks that a slab computed on the CPU agrees with the slab of the 3D
 * texture of the same view: at most SLAB_PIXEL_FRACTION of the canvas
 * differs by more than SLAB_TOLERANCE grey levels.
 */
function expectSameSlab(
  gpuPicture: ViewportPixels,
  cpuPicture: ViewportPixels,
  label: string
): void {
  const difference = compareViewportPixels(gpuPicture, cpuPicture);
  const differingPixels = countPixelsDifferingBy(
    gpuPicture,
    cpuPicture,
    SLAB_TOLERANCE
  );

  console.log(
    `${label}: ${differingPixels} of ${cpuPicture.width * cpuPicture.height} pixels differ by more than ${SLAB_TOLERANCE} grey levels, ${difference.differingPixels} at all, largest difference ${difference.maxDifference}`
  );
  expect(difference.sameSize, `${label}: canvas size`).toBe(true);
  expect(
    differingPixels,
    `${label}: pixels that differ by more than ${SLAB_TOLERANCE} grey levels (largest difference ${difference.maxDifference}, ${difference.differingPixels} pixels differ at all)`
  ).toBeLessThanOrEqual(
    cpuPicture.width * cpuPicture.height * SLAB_PIXEL_FRACTION
  );
}

test.describe('Automatic texture selection with a slab', () => {
  test.setTimeout(420000);

  test('computes a slab of up to 10 mm on the CPU with no 3D texture, in agreement with the slab of the 3D texture, draws a thicker one on the GPU volume path with the CT visible, and frees the 3D texture when the slab is off', async ({
    page,
  }) => {
    await openExample(page, '3d');

    const gpuPictures = new Map<number, ViewportPixels>();

    for (const thickness of STOPS) {
      await setMip(page, thickness, GPU_VOLUME_MODE);
      gpuPictures.set(thickness, await readCoronal(page));
    }

    await setCoronalSlab(
      page,
      CPU_SLAB_MAX_THICKNESS_MM,
      'AVERAGE_INTENSITY_BLEND'
    );
    await expectCoronalModes(page, GPU_VOLUME_MODE);
    await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });

    const gpuAverage = await readCoronal(page);

    await setSlabOff(page, GPU_VOLUME_MODE);
    await switchTextureMode(page, 'auto', SAMPLED_MODE);

    await expect
      .poll(() => getTextureBytesUsed(page), { timeout: SWITCH_TIMEOUT_MS })
      .toBe(0);

    const plainPicture = await readCoronal(page);

    expectContent(plainPicture, 'plain slice');

    await startFrameRecorder(page);
    await markStop(page);

    const stepTolerances: Record<
      number,
      { pixelTolerance: number; tolerance: number }
    > = {};

    let previousPicture = plainPicture;

    for (const [index, thickness] of STOPS.entries()) {
      const onCpu = thickness <= CPU_SLAB_MAX_THICKNESS_MM;
      const label = `MIP ${thickness} mm with automatic texture selection`;

      await setMip(page, thickness, onCpu ? SAMPLED_MODE : GPU_VOLUME_MODE);
      await markStop(page);

      const picture = await readCoronal(page);

      expectContent(picture, label);

      if (onCpu) {
        const pixelTolerance =
          picture.width * picture.height * VOXEL_GRID_SLAB_PIXEL_FRACTION;

        expectSameSlab(
          gpuPictures.get(thickness),
          picture,
          `${label}, on the CPU, against the 3D texture with a 3D texture request`
        );
        await expect
          .poll(() => getTextureBytesUsed(page), {
            timeout: SWITCH_TIMEOUT_MS,
            message: `${label}: bytes of 3D textures`,
          })
          .toBe(0);
        expect(
          countPixelsDifferingBy(previousPicture, picture, SLAB_TOLERANCE),
          `${label}: pixels that differ by more than ${SLAB_TOLERANCE} grey levels from the stop before, so a frame of the stop before is not taken for this one`
        ).toBeGreaterThan(pixelTolerance);
        stepTolerances[index] = { pixelTolerance, tolerance: SLAB_TOLERANCE };
      } else {
        expectSamePicture(
          gpuPictures.get(thickness),
          picture,
          `${label} against a 3D texture request`
        );
        expect(
          await getTextureBytesUsed(page),
          `${label}: bytes of 3D textures`
        ).toBeGreaterThan(0);
      }

      previousPicture = picture;
    }

    await setSlabOff(page, SAMPLED_MODE);
    await markStop(page);

    const steps = await stopFrameRecorder(page, stepTolerances);

    steps.forEach(({ step, frames, intermediate }) => {
      expect(
        intermediate,
        `step ${step}: frames (of ${frames} kept) that show neither stop`
      ).toEqual([]);
    });

    expectSamePicture(
      plainPicture,
      await readCoronal(page),
      'plain slice after the slab'
    );
    await expect
      .poll(() => getTextureBytesUsed(page), { timeout: SWITCH_TIMEOUT_MS })
      .toBe(0);

    await setCoronalSlab(
      page,
      CPU_SLAB_MAX_THICKNESS_MM,
      'AVERAGE_INTENSITY_BLEND'
    );
    await expectCoronalModes(page, SAMPLED_MODE);
    await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });
    expectSameSlab(
      gpuAverage,
      await readCoronal(page),
      'average 10 mm, on the CPU, against the 3D texture with a 3D texture request'
    );
    expect(await getTextureBytesUsed(page)).toBe(0);
  });

  test('keeps the CT visible when only the CT moves to the GPU volume path', async ({
    page,
  }) => {
    await openExample(page, '3d');

    await setCoronalSlab(page, 40, 'MAXIMUM_INTENSITY_BLEND', [CT_DATA_ID]);
    await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });

    const gpuPicture = await readCoronal(page);

    expectContent(gpuPicture, 'CT MIP 40 mm with a 3D texture request');

    await setCoronalSlab(page, 0, 'COMPOSITE', [CT_DATA_ID]);
    await switchTextureMode(page, 'auto', SAMPLED_MODE);
    await setCoronalSlab(page, 40, 'MAXIMUM_INTENSITY_BLEND', [CT_DATA_ID]);
    await expectCoronalModes(page, GPU_VOLUME_MODE, SAMPLED_MODE);
    await waitForRenderSettled(page, { quietMs: 800, timeout: 30000 });

    const picture = await readCoronal(page);
    const differingPixels = countPixelsDifferingBy(
      gpuPicture,
      picture,
      FRAME_TOLERANCE
    );

    expect(
      differingPixels,
      'CT MIP 40 mm on the GPU volume path under a sampled PT: pixels that differ by more than ' +
        `${FRAME_TOLERANCE} grey levels from the picture with a 3D texture request`
    ).toBeLessThanOrEqual(
      picture.width * picture.height * MAX_PATH_EDGE_FRACTION
    );
  });

  test('switches automatic texture selection with no intermediate picture', async ({
    page,
  }) => {
    await openExample(page, 'auto');

    await startFrameRecorder(page);
    await markStop(page);

    for (const mode of ['3d', 'auto', '3d', 'auto'] as const) {
      await switchTextureMode(
        page,
        mode,
        mode === 'auto' ? SAMPLED_MODE : GPU_VOLUME_MODE
      );
      await markStop(page);
    }

    const steps = await stopFrameRecorder(page);

    steps.forEach(({ step, frames, intermediate }) => {
      expect(
        intermediate,
        `switch ${step}: frames (of ${frames} kept) that show neither stop`
      ).toEqual([]);
    });
  });
});
