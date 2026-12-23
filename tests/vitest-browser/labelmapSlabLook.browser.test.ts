import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { registerHeldImageStack, type HeldImageStack } from './harness';

// A slab shows the labels that lie in its depth, and draws each of them as the
// slice does: on the same rows and columns, as strong, and whatever its number.
// The slabs here are 2D planes of a volume, projected on the GPU or the CPU.

const { BlendModes, InterpolationType, OrientationAxis, ViewportType } = Enums;
const COUNT = 32;
const GREY = 80;

let stack: HeldImageStack;
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  coreInit();
  init();
});

afterEach(() => {
  closePanes();
  destroy();
});

function closePanes() {
  segmentation.removeAllSegmentations();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  stack?.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A coronal pane of a volume, so the slabs project along the rows. */
async function openPane(
  renderBackend: 'gpu' | 'cpu',
  size: number,
  value: (slice: number) => number = () => GREY
) {
  stack = registerHeldImageStack({ name: 'ct', sliceCount: COUNT, value });
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
  engine = new RenderingEngine('engine');

  const element = document.createElement('div');

  element.style.width = element.style.height = `${size}px`;
  document.body.appendChild(element);
  elements.push(element);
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
      orientation: OrientationAxis.CORONAL,
      appearance: {
        voiRange: { lower: 0, upper: 255 },
        interpolationType: InterpolationType.NEAREST,
      },
    },
  });

  return viewport;
}

/** Gives a label to the voxels that `labelOf` names. */
function addMask(
  labelOf: (x: number, y: number, z: number) => number,
  colorOf: (label: number) => number[] = () => [255, 0, 0]
) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(
    stack.imageIds
  );
  const labels = new Set<number>();

  images.forEach(({ voxelManager, width, height }, z) => {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const label = labelOf(x, y, z);

        if (label) {
          labels.add(label);
          voxelManager.setAtIndex(y * width + x, label);
        }
      }
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries(
        [...labels].map((label) => [label, { color: colorOf(label) }])
      ),
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: stack.imageIds,
        },
      },
    },
  ] as never);
}

const setStyle = (viewport: PlanarViewport, style: Record<string, unknown>) =>
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderFill: true,
    smoothEdges: false,
    ...style,
  } as never);

/** Sets the depth of the picture, and waits until the mask has it. */
async function setSlab(viewport: PlanarViewport, slabThickness: number) {
  viewport.setDisplaySetAppearance({
    slabThickness,
    blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
  });
  await expect
    .poll(() => viewport.getRenderPlan().map(({ slab }) => slab), {
      timeout: 4000,
    })
    .toEqual([slabThickness, slabThickness]);
  await wait(200);
}

function pixelsOf(viewport: PlanarViewport) {
  const canvas = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context2d = copy.getContext('2d');

  context2d.drawImage(canvas, 0, 0);

  return {
    at: (world: Types.Point3) => {
      const [x, y] = viewport.worldToCanvas(world).map(Math.floor);

      return Array.from(context2d.getImageData(x, y, 1, 1).data).slice(0, 3);
    },
    /** The column of pixels through a point, from the top to the bottom. */
    column: (world: Types.Point3) => {
      const [x] = viewport.worldToCanvas(world).map(Math.floor);
      const { data } = context2d.getImageData(x, 0, 1, copy.height);

      return Array.from({ length: copy.height }, (_, row) =>
        Array.from(data.slice(4 * row, 4 * row + 3))
      );
    },
  };
}

const isRed = ([red, green]: number[]) => red - green > 60;

describe.each(['gpu', 'cpu'] as const)('A mask in a slab on the %s', (on) => {
  // Rows of these images, with one empty image between two filled ones.
  const filled = [2, 3, 4, 6, 7, 8, 11, 13, 20, 22];

  // At these sizes a pixel centre falls on the face between two images.
  test.each([
    [160, 'a fill', { renderOutline: false, fillAlpha: 1 }],
    [144, 'a fill', { renderOutline: false, fillAlpha: 1 }],
    ...[104, 208, 240].map(
      (size) =>
        [
          size,
          'an outline',
          { renderOutline: true, outlineWidth: 1, fillAlpha: 1 },
        ] as const
    ),
  ] as const)(
    'leaves an image without a label empty, at %i pixels with %s',
    async (size, _name, style) => {
      const viewport = await openPane(on, size, (slice) => 100 + slice * 4);

      setStyle(viewport, style);
      addMask((x, _y, z) => (x >= 16 && filled.includes(z) ? 1 : 0));

      const rows = async (slabThickness: number) => {
        await setSlab(viewport, slabThickness);

        const { column } = pixelsOf(viewport);

        return {
          mask: column([24, 16, 16]).map(isRed),
          picture: column([8, 16, 16]).map(([grey]) => grey),
        };
      };
      const slice = await rows(0);

      // Every filled image stands apart, so the empty ones between them show.
      expect(
        slice.mask.filter((red, row) => red && !slice.mask[row - 1])
      ).toHaveLength(6);
      expect(await rows(4)).toEqual(slice);
    }
  );

  test('shows a label of a neighbouring plane inside its depth only', async () => {
    const viewport = await openPane(on, 128);

    setStyle(viewport, { renderOutline: false, fillAlpha: 1 });
    const { focalPoint } = viewport.getResolvedView().toICamera();
    const plane = Math.round(focalPoint[1]);

    addMask((x, y) => (y === plane + 3 && x >= 16 ? 1 : 0));
    await expect
      .poll(() => viewport.getRenderPlan().length, { timeout: 3000 })
      .toBe(2);

    const shows = async (slabThickness: number) => {
      await setSlab(viewport, slabThickness);

      return isRed(pixelsOf(viewport).at([24, plane, 16]));
    };

    expect(await shows(0)).toBe(false);
    expect(await shows(3)).toBe(false);
    expect(await shows(8)).toBe(true);
    expect(await shows(3)).toBe(false);
  });

  test.each([false, true])(
    'dims its outline with its fill, with smooth edges: %s',
    async (smoothEdges) => {
      const viewport = await openPane(on, 128);

      setStyle(viewport, {
        renderOutline: true,
        outlineWidth: 6,
        outlineOpacity: 1,
        fillAlpha: 0.5,
        smoothEdges,
      });
      addMask((x) => (x >= 8 && x < 24 ? 1 : 0));

      for (const slabThickness of [10, 0]) {
        await setSlab(viewport, slabThickness);

        const { displaySetId } = viewport
          .getActors()
          .find(({ representationUID }) => representationUID);
        const strength = () => {
          const [red, green] = pixelsOf(viewport).at([8.25, 16, 16]);

          return red - green;
        };
        const is = async (opacity: number) => {
          viewport.setDisplaySetAppearance(displaySetId, { opacity });
          await expect
            .poll(() => Math.abs(strength() - 255 * opacity), {
              timeout: 3000,
            })
            .toBeLessThan(6);
        };

        for (const opacity of [1, 0.5, 0, 1]) await is(opacity);
      }
    }
  );

  test('shows again when its display set does, after a change of its style', async () => {
    const viewport = await openPane(on, 128);

    setStyle(viewport, { renderOutline: false, fillAlpha: 1 });
    addMask((x) => (x >= 16 ? 1 : 0));

    for (const slabThickness of [10, 0]) {
      await setSlab(viewport, slabThickness);

      const { displaySetId } = viewport
        .getActors()
        .find(({ representationUID }) => representationUID);
      const isShown = () => isRed(pixelsOf(viewport).at([24, 16, 16]));

      await expect.poll(isShown, { timeout: 3000 }).toBe(true);
      viewport.setDisplaySetAppearance(displaySetId, { visible: false });
      setStyle(viewport, { renderOutline: false, fillAlpha: 0.9 });
      await wait(150);
      expect(isShown()).toBe(false);
      viewport.setDisplaySetAppearance(displaySetId, { visible: true });
      await expect.poll(isShown, { timeout: 3000 }).toBe(true);
    }
  });

  test('draws its segments the same way, also those above 31', async () => {
    const labels = [1, 31, 32, 60, 200];
    const viewport = await openPane(on, 256);
    const { focalPoint } = viewport.getResolvedView().toICamera();
    const plane = Math.round(focalPoint[1]);
    // Squares of 5 by 16 voxels beside each other, two planes behind the view.
    const columnOf = (index: number) => 1 + index * 6;

    addMask((x, y, z) => {
      const index = Math.floor((x - 1) / 6);

      return x > 0 &&
        (x - 1) % 6 < 5 &&
        Math.abs(y - plane) === 2 &&
        z >= 8 &&
        z < 24
        ? (labels[index] ?? 0)
        : 0;
    });
    setStyle(viewport, {
      renderOutline: true,
      outlineWidth: 1,
      outlineOpacity: 1,
      fillAlpha: 0.5,
    });
    await setSlab(viewport, 10);

    const { at } = pixelsOf(viewport);
    const looks = labels.map((_, index) => {
      const x = columnOf(index);

      return {
        inside: at([x + 2, plane, 16]),
        // On the CPU the outline is a pixel wide, so the row before it is the
        // picture and the voxel at the edge has the fill or the outline.
        edge: isRed(at([x + 2, plane, 8])),
        beside: at([x + 2, plane, 5]),
      };
    });

    expect(looks[0].edge).toBe(true);
    expect(isRed(looks[0].inside)).toBe(true);
    expect(looks[0].inside[1]).toBeGreaterThan(20);
    expect(looks[0].beside).toEqual([GREY, GREY, GREY]);
    looks.forEach((look) => expect(look).toEqual(looks[0]));
  });
});

test('A mask with outlines shows the label nearest the viewer in a slab on the gpu, whatever its number', async () => {
  const viewport = await openPane('gpu', 128);
  const { focalPoint, viewPlaneNormal } = viewport
    .getResolvedView()
    .toICamera();
  const plane = Math.round(focalPoint[1]);
  // The normal points to the viewer.
  const [front, back] = [2, -2].map(
    (depth) => plane + depth * Math.sign(viewPlaneNormal[1])
  );
  const pairs = [
    [5, 60],
    [60, 5],
    [60, 200],
    [200, 60],
  ];
  const colors: Record<number, number[]> = {
    5: [255, 0, 0],
    60: [0, 255, 0],
    200: [0, 0, 255],
  };

  addMask(
    (x, y) => {
      const [near, far] = pairs[Math.floor(x / 8)];

      return y === front ? near : y === back ? far : 0;
    },
    (label) => colors[label]
  );
  setStyle(viewport, {
    renderOutline: true,
    outlineWidth: 1,
    outlineOpacity: 1,
    fillAlpha: 1,
  });
  await setSlab(viewport, 10);

  const { at } = pixelsOf(viewport);

  expect(pairs.map((_, index) => at([index * 8 + 4, plane, 16]))).toEqual(
    pairs.map(([near]) => colors[near])
  );
});
