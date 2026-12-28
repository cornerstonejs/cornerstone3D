import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  getWebWorkerManager,
  imageLoader,
  init as initCore,
  metaData,
  type Types,
} from '@cornerstonejs/core';
import {
  destroy,
  Enums,
  init as initTools,
  segmentation,
} from '@cornerstonejs/tools';
import { Image, ImageType, IntTypes, PixelTypes } from 'itk-wasm';
import {
  morphologicalContourInterpolation,
  setPipelinesBaseUrl,
} from '@itk-wasm/morphological-contour-interpolation';
import { interpolate } from '../../packages/labelmap-interpolation/src';

// The interpolation sends only a part of the mask to its worker. The result has to
// be the one that the filter gives for the whole mask, in every voxel. Both are the
// real filter.

const SIZE: Types.Point3 = [48, 40, 24];
const [WIDTH, HEIGHT, DEPTH] = SIZE;
const pipelinesBaseUrl = new URL(
  '/node_modules/@itk-wasm/morphological-contour-interpolation/dist/pipelines',
  location.origin
).href;

type Voxel = [number, number, number];
type Shape = (add: (...voxel: Voxel) => void) => void;

/** A disk on a plane of the mask, with a hole when `inner` is given. */
function disk(
  axis: number,
  at: number,
  [u, v]: [number, number],
  radius: number,
  inner = -1
): Shape {
  return (add) => {
    for (let b = Math.ceil(v - radius); b <= v + radius; b++)
      for (let a = Math.ceil(u - radius); a <= u + radius; a++) {
        const distance = Math.hypot(a - u, b - v);
        if (distance > radius || distance <= inner) continue;
        const voxel = [a, b];
        voxel.splice(axis, 0, at);
        add(...(voxel as Voxel));
      }
  };
}
/** Rows of digits on a slice, with their first one at column x and row y. */
const picture =
  (z: number, [x, y]: [number, number], rows: string[]): Shape =>
  (add) =>
    rows.forEach((row, j) =>
      [...row].forEach((digit, i) => digit === '1' && add(x + i, y + j, z))
    );

function maskOf(shapes: Shape[]) {
  const mask = new Uint8Array(WIDTH * HEIGHT * DEPTH);
  for (const shape of shapes)
    shape((i, j, k) => {
      if (i < 0 || i >= WIDTH || j < 0 || j >= HEIGHT || k < 0 || k >= DEPTH)
        return;
      mask[(k * HEIGHT + j) * WIDTH + i] = 1;
    });
  return mask;
}

const cross = ([a, b, c]: number[], [x, y, z]: number[]) => [
  b * z - c * y,
  c * x - a * z,
  a * y - b * x,
];
const AXIAL = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const angle = 0.5;
const ROW = [Math.cos(angle), 0, Math.sin(angle)];
const OBLIQUE = [...ROW, 0, 1, 0, ...cross(ROW, [0, 1, 0])];
const grid = (direction = AXIAL) => ({
  spacing: [0.8, 1.2, 2.5] as Types.Point3,
  origin: [-20, 7, 100] as Types.Point3,
  direction: direction as Types.Mat3,
});

const provider = (type: string, imageId: string) =>
  type === 'generalSeriesModule' && imageId.startsWith('ct:')
    ? { modality: 'CT', seriesInstanceUID: 'ct' }
    : undefined;

beforeEach(() => {
  initCore();
  initTools();
  metaData.addProvider(provider, 20000);
});
afterEach(() => {
  vi.restoreAllMocks();
  metaData.removeProvider(provider);
  segmentation.removeAllSegmentations();
  displaySetRegistry.clear();
  cache.purgeCache();
  destroy();
});

/** Puts the mask in a segmentation over images, and gives the way to read it. */
function addSegmentation(mask: Uint8Array, direction?: number[]) {
  const { origin, spacing, direction: axes } = grid(direction);
  const imageIds = Array.from({ length: DEPTH }, (_, k) => `ct:${k}`);
  imageIds.forEach((imageId, k) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Uint8Array(WIDTH * HEIGHT),
      dimensions: [WIDTH, HEIGHT],
      spacing: [spacing[0], spacing[1]],
      origin: origin.map(
        (o, d) => o + k * spacing[2] * axes[6 + d]
      ) as Types.Point3,
      direction: axes,
      frameOfReferenceUID: 'frame',
    })
  );
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const frame = WIDTH * HEIGHT;
  images.forEach((image, k) =>
    (image.getPixelData() as Uint8Array).set(
      mask.subarray(k * frame, (k + 1) * frame)
    )
  );
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
  return () => {
    const stored = new Uint8Array(mask.length);
    images.forEach((image, k) =>
      stored.set(image.getPixelData() as Uint8Array, k * frame)
    );
    return stored;
  };
}

/** What the filter makes of the whole mask. */
async function filterWhole(
  mask: Uint8Array,
  options: Record<string, unknown>,
  direction?: number[]
) {
  const image = new Image(
    new ImageType(3, IntTypes.UInt8, PixelTypes.Scalar, 1)
  );
  const { origin, spacing, direction: axes } = grid(direction);
  Object.assign(image, {
    name: 'whole',
    origin,
    spacing,
    direction: new Float64Array(axes),
    size: [...SIZE],
    data: mask.slice(),
  });
  setPipelinesBaseUrl(pipelinesBaseUrl);
  const { outputImage } = await morphologicalContourInterpolation(image, {
    ...options,
    label: 1,
    webWorker: false,
  });
  return outputImage.data as Uint8Array;
}

const count = (mask: Uint8Array) => mask.reduce((sum, value) => sum + value, 0);
const slicesOf = (mask: Uint8Array) => {
  const found = new Set<number>();
  mask.forEach((value, i) => {
    if (value) found.add(Math.floor(i / (WIDTH * HEIGHT)));
  });
  return [...found];
};

const twoDisks = [disk(2, 8, [20, 18], 4), disk(2, 12, [23, 20], 3)];
// The filter turns the bar of the first one toward the second one. On its way it
// fills two rows above both of them.
const barAndCorner = [
  picture(
    8,
    [22, 17],
    ['1111111111111', '1111111111111', '0100001111111', '0100000000000']
  ),
  picture(
    12,
    [22, 17],
    [
      '1000000000000',
      '1000000000000',
      '1000000000000',
      '1111110000000',
      '1111110000000',
      '1111110000000',
      '0111110000000',
    ]
  ),
];

type Case = {
  shapes: Shape[];
  options?: Record<string, unknown>;
  direction?: number[];
  /** Whether a part of the mask is enough. */
  part?: boolean;
};
const cases: Record<string, Case> = {
  'two disks on slices': { shapes: twoDisks },
  'two disks on rows': {
    shapes: [disk(1, 14, [20, 10], 4), disk(1, 19, [22, 11], 3)],
  },
  'two disks on columns': {
    shapes: [disk(0, 20, [18, 10], 4), disk(0, 25, [20, 11], 3)],
  },
  'images that are tilted': { shapes: twoDisks, direction: OBLIQUE },
  'a contour that turns beyond the box around both': { shapes: barAndCorner },
  'a segment at three borders': {
    shapes: [disk(2, 0, [1, 38], 5), disk(2, 4, [3, 36], 4)],
  },
  'a segment that ends in two branches': {
    shapes: [
      disk(2, 8, [22, 18], 5),
      disk(2, 12, [18, 18], 2),
      disk(2, 12, [27, 18], 2),
    ],
  },
  'a segment with a hole': {
    shapes: [disk(2, 8, [20, 18], 6, 2), disk(2, 12, [22, 18], 5, 2)],
  },
  'drawings that are far apart': {
    shapes: [disk(2, 6, [20, 18], 3), disk(2, 16, [22, 19], 4)],
  },
  'the optimal alignment and dilations': {
    shapes: barAndCorner,
    options: {
      axis: 2,
      noHeuristicAlignment: true,
      noUseDistanceTransform: true,
    },
  },
  'slices that the application names': {
    shapes: twoDisks,
    options: {
      useCustomSlicePositions: true,
      labeledSliceIndicesAxis: 2,
      labeledSliceIndices: [8, 12],
    },
    part: false,
  },
};

test.each(Object.keys(cases))(
  'fills the same voxels as the whole mask, for %s',
  async (name) => {
    const { shapes, options = {}, direction, part = true } = cases[name];
    const mask = maskOf(shapes);
    const stored = addSegmentation(mask, direction);
    const send = vi.spyOn(getWebWorkerManager(), 'executeTask');
    const changed = await interpolate({
      segmentationId: 'mask',
      segmentIndex: 1,
      configuration: { ...options, pipelinesBaseUrl },
    });
    const expected = await filterWhole(mask, options, direction);
    expect(changed).toBe(true);
    expect(count(expected)).toBeGreaterThan(count(mask));
    expect(stored()).toEqual(expected);
    const { mask: sent } = send.mock.calls[0][2] as { mask: Uint8Array };
    if (part) expect(sent.length).toBeLessThan(mask.length);
    else expect(sent.length).toBe(mask.length);
  },
  20000
);

test('the contour that turns leaves the box around the segment', async () => {
  // Or a border of one voxel would do.
  const mask = maskOf(barAndCorner);
  const result = await filterWhole(mask, {});
  const firstRow = (of: Uint8Array) =>
    Math.min(
      ...Array.from(of, (value, i) =>
        value ? Math.floor(i / WIDTH) % HEIGHT : HEIGHT
      )
    );
  expect(firstRow(mask)).toBe(17);
  expect(firstRow(result)).toBe(15);
}, 20000);

test.each([
  ['a segment without voxels', []],
  ['a segment on one slice', [disk(2, 8, [20, 18], 4)]],
])(
  'changes nothing for %s',
  async (_, shapes: Shape[]) => {
    const mask = maskOf(shapes);
    const stored = addSegmentation(mask);
    expect(
      await interpolate({
        segmentationId: 'mask',
        segmentIndex: 1,
        configuration: { pipelinesBaseUrl },
      })
    ).toBe(false);
    expect(stored()).toEqual(mask);
    expect(slicesOf(stored())).toEqual(shapes.length ? [8] : []);
  },
  20000
);
