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
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { renderAndWait } from './harness';
import { wait } from './harness/wait';

// A label from a file of its own, such as a NIfTI label over a DICOM series.
// It names no source images, and the two files round the position and the
// directions of the same slice in their own ways.

const SIZE = 256;
const COUNT = 6;
const SPACING = 3.3;
const { OrientationAxis, ViewportType } = Enums;

type Vector = [number, number, number];
type Rounding = { position?: number; direction?: number };

let engine: RenderingEngine;
let element: HTMLDivElement;

const provider = (type: string, imageId: string) =>
  utilities.genericMetadataProvider.get(type, imageId);

beforeEach(() => {
  coreInit();
  init();
  metaData.addProvider(provider, 10000);
  element = document.createElement('div');
  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  engine = new RenderingEngine('engine');
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  engine.destroy();
  destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  element.remove();
});

const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vector) => a.map((v) => v / Math.hypot(...a)) as Vector;

const ROW = unit([0.9986, 0.0312, -0.0421]);
const COLUMN = unit(cross(cross(ROW, [0.0177, 0.9781, 0.2074]), ROW));
const NORMAL = cross(ROW, COLUMN);
const ORIGIN: Vector = [-122.8713, -141.2297, 35.1182];

const round = (values: number[], decimals?: number) =>
  values.map((v) => (decimals === undefined ? v : +v.toFixed(decimals)));

type Grid = { row: Vector; column: Vector; normal: Vector; origin: Vector };
const OBLIQUE = { row: ROW, column: COLUMN, normal: NORMAL, origin: ORIGIN };

/** The images of a series of `COUNT` slices, all of one value. */
function addImages(
  name: string,
  value: number,
  { row, column, normal, origin }: Grid,
  { position, direction }: Rounding = {}
) {
  return Array.from({ length: COUNT }, (_, k) => {
    const imageId = `local:${name}-${k}`;

    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Uint8Array(SIZE * SIZE).fill(value),
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: round(
        origin.map((v, axis) => v + k * SPACING * normal[axis]),
        position
      ) as Types.Point3,
      direction: [
        ...round([...row, ...column], direction),
        ...normal,
      ] as Types.Mat3,
      frameOfReferenceUID: '1.2.3',
    });
    utilities.genericMetadataProvider.add(imageId, {
      type: 'generalSeriesModule',
      metadata: { modality: 'MR', seriesInstanceUID: `1.2.3.${name}` },
    });

    return imageId;
  });
}

async function open(
  renderBackend: 'gpu' | 'cpu',
  images: string[],
  label: string[]
) {
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.PLANAR,
    element,
  });

  const viewport = engine.getViewport<PlanarViewport>('pane');

  displaySetRegistry.add('images', { imageIds: images });
  await viewport.setDisplaySets({
    displaySetId: 'images',
    options: { orientation: OrientationAxis.ACQUISITION, renderBackend },
  });
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 1,
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'label',
      segments: { 1: { color: [255, 0, 0] } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: label },
      },
    },
  ]);
  await wait(100);

  return viewport;
}

/** The part of the picture that the label covers, in percent. */
async function covered(viewport: PlanarViewport) {
  await renderAndWait(element, viewport);

  const canvas = viewport.getCanvas();
  const { data } = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);
  let label = 0;
  let shown = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i] + data[i + 1] + data[i + 2] > 0) {
      shown++;
      label += Number(data[i] > data[i + 1] + 40);
    }
  }

  return Math.round((100 * label) / shown);
}

/** The label covers every slice, and stays complete as the view moves. */
async function expectComplete(viewport: PlanarViewport) {
  const parts: number[] = [];

  for (let k = 0; k < COUNT; k++) {
    await viewport.setImageIdIndex(k);
    parts.push(await covered(viewport));
  }
  expect(parts).toEqual(Array(COUNT).fill(100));

  const moved: number[] = [];

  viewport.setViewFraming({ zoom: 1.4 });
  moved.push(await covered(viewport));
  viewport.setViewFraming({ pan: [40, 31] });
  moved.push(await covered(viewport));
  viewport.resetViewState();
  moved.push(await covered(viewport));
  expect(moved).toEqual([100, 100, 100]);
}

describe.each(['gpu', 'cpu'] as const)('drawn on the %s', (backend) => {
  test.each([
    ['all decimals', {}],
    ['directions of 7 decimals', { direction: 7 }],
    ['directions of 5 decimals', { direction: 5 }],
    ['directions of 4 decimals', { direction: 4 }],
    ['positions of 5 decimals', { position: 5 }],
    ['positions of 4 decimals', { position: 4 }],
    ['positions of 3 decimals', { position: 3 }],
    ['positions of 1 decimal', { position: 1 }],
  ] as [string, Rounding][])(
    'a label covers every slice of images with %s',
    async (_name, rounding) => {
      await expectComplete(
        await open(
          backend,
          addImages('images', 90, OBLIQUE, rounding),
          addImages('label', 1, OBLIQUE)
        )
      );
    }
  );

  test.each([1e-5, 2e-5, 1e-4])(
    'a label that is tilted by %f covers every slice',
    async (tilt) => {
      const axial: Grid = {
        row: [1, 0, 0],
        column: [0, 1, 0],
        normal: [0, 0, 1],
        origin: [-127.5, -127.5, 10],
      };

      await expectComplete(
        await open(
          backend,
          addImages('images', 90, axial),
          addImages('label', 1, {
            ...axial,
            row: unit([1, 0, tilt]),
            normal: unit([-tilt, 0, 1]),
          })
        )
      );
    }
  );
});
