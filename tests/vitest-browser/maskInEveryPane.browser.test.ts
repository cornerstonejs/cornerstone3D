// A mask in three panes at once, one along its images and two across them. Each
// pane shows the label of the voxel that lies under a pixel, however it is
// turned. The images are not square, and the voxels have three sizes, so a row
// in place of a column is seen.

import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  init as coreInit,
  RenderingEngine,
  volumeLoader,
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

const { AXIAL, CORONAL, SAGITTAL } = Enums.OrientationAxis;
const PANE = 200;
const DIMENSIONS: Types.Point3 = [13, 10, 7];
const [COLUMNS, ROWS] = DIMENSIONS;
const SPACING: Types.Point3 = [3, 4, 5];
const ORIGIN: Types.Point3 = [-40, 25, 60];
const COLORS: Types.RGB[] = [
  [0, 0, 0],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
];

/** Which segment a voxel belongs to, 0 for none. */
let segmentAt: (voxel: number[]) => number;
let engine: RenderingEngine;
let elements: HTMLElement[] = [];

beforeEach(() => {
  coreInit();
  init();
  engine = new RenderingEngine('engine');
  segmentAt = ([i, j, k]) => (7 * i + 11 * j + 5 * k + i * j) % 4;
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  engine.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  destroy();
  elements.forEach((element) => element.remove());
  elements = [];
});

function addVolume(
  name: string,
  scalarData: Uint8Array | Uint16Array
): Types.IImageVolume {
  const bits = 8 * scalarData.BYTES_PER_ELEMENT;
  const volume = volumeLoader.createLocalVolume(`local:${name}`, {
    scalarData,
    dimensions: DIMENSIONS,
    spacing: SPACING,
    origin: ORIGIN,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: name === 'ct' ? 'CT' : 'SEG',
      FrameOfReferenceUID: 'frame',
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: bits,
      BitsStored: bits,
      HighBit: bits - 1,
      PixelRepresentation: 0,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [SPACING[1], SPACING[0]],
      Rows: ROWS,
      Columns: COLUMNS,
      VOILUTFunction: 'LINEAR',
      voiLut: [{ windowCenter: 128, windowWidth: 256 }],
    },
  });

  displaySetRegistry.add(name, { volumeId: volume.volumeId });

  return volume;
}

/** A black picture, and a mask whose labels are `first`, `first + 1`, ... */
function addMask(
  Labels: typeof Uint8Array | typeof Uint16Array,
  first: number
) {
  const count = DIMENSIONS.reduce((product, length) => product * length, 1);
  const labels = new Labels(count).map((_, n) => {
    const row = Math.floor(n / COLUMNS);
    const segment = segmentAt([
      n % COLUMNS,
      row % ROWS,
      Math.floor(row / ROWS),
    ]);

    return segment && first + segment - 1;
  });

  addVolume('ct', new Uint8Array(count));

  const { volumeId, voxelManager } = addVolume('mask', labels);

  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries(
        COLORS.slice(1).map((color, index) => [first + index, { color }])
      ),
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId },
      },
    },
  ]);

  return voxelManager as Types.IVoxelManager<number>;
}

async function openPane(
  orientation: Enums.OrientationAxis,
  renderBackend: 'cpu' | 'gpu'
): Promise<PlanarViewport> {
  const element = document.createElement('div');

  element.style.cssText = `width:${PANE}px;height:${PANE}px;float:left`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({
    viewportId: orientation,
    type: Enums.ViewportType.PLANAR,
    element,
  });

  const viewport = engine.getViewport<PlanarViewport>(orientation);

  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation, renderBackend },
  });
  context.forViewport(viewport).setDefaultStyle('Labelmap', {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 1,
  });

  return viewport;
}

/** The pixels of a pane that show another segment than the voxel under them. */
function wrongPixels(viewport: PlanarViewport) {
  const canvas = viewport.getCanvas();
  const scale = canvas.width / PANE;
  const { data } = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);
  const wrong: string[] = [];
  let compared = 0;

  for (let y = 2.5; y < PANE; y += 5) {
    for (let x = 2.5; x < PANE; x += 5) {
      const place = viewport
        .canvasToWorld([x, y])
        .map((value, axis) => (value - ORIGIN[axis]) / SPACING[axis]);
      const voxel = place.map((value) => Math.round(value));
      const isBeside = voxel.some(
        (value, axis) => value < 0 || value >= DIMENSIONS[axis]
      );
      // Rounding can give a pixel at the edge of a voxel to its neighbour.
      const isAtEdge = place.some(
        (value, axis) => Math.abs(value - voxel[axis]) > 0.4
      );

      if (isBeside || isAtEdge) {
        continue;
      }

      const pixel =
        4 * (Math.floor(y * scale) * canvas.width + Math.floor(x * scale));
      const shown = [...data.subarray(pixel, pixel + 3)];
      const color = COLORS[segmentAt(voxel)];

      compared++;
      if (shown.some((value, n) => value !== color[n])) {
        wrong.push(`${voxel} shows ${shown} at ${x}, ${y}`);
      }
    }
  }

  return compared > 200 ? wrong : [`only ${compared} pixels to compare`];
}

const expectLabels = (viewports: PlanarViewport[], message: string) =>
  expect
    .poll(() => viewports.flatMap((pane) => wrongPixels(pane).slice(0, 3)), {
      message,
    })
    .toEqual([]);

test.each([
  ['the GPU', 'gpu', Uint8Array, 1],
  ['the GPU, with labels above 255', 'gpu', Uint16Array, 1000],
  ['the CPU', 'cpu', Uint8Array, 1],
] as const)(
  'three panes show each voxel of a mask at its place, on %s',
  async (_name, renderBackend, Labels, first) => {
    const labels = addMask(Labels, first);
    const panes = [
      await openPane(AXIAL, renderBackend),
      await openPane(SAGITTAL, renderBackend),
      await openPane(CORONAL, renderBackend),
    ];

    await expectLabels(panes, 'as opened');

    for (const framing of [
      { flipHorizontal: true },
      { flipVertical: true },
      { rotation: 90 },
      { flipHorizontal: false, flipVertical: false, rotation: 0 },
    ]) {
      panes.forEach((pane) => pane.setViewFraming(framing));
      await expectLabels(panes, JSON.stringify(framing));
    }

    panes.forEach((pane) => pane.scroll(2));
    await expectLabels(panes, 'after a scroll');

    // A block that every pane cuts.
    const before = segmentAt;

    segmentAt = (voxel) =>
      voxel.every((v, axis) => Math.abs(v - (DIMENSIONS[axis] >> 1)) < 3)
        ? 2
        : before(voxel);
    for (let k = 0; k < DIMENSIONS[2]; k++) {
      for (let j = 0; j < ROWS; j++) {
        for (let i = 0; i < COLUMNS; i++) {
          const segment = segmentAt([i, j, k]);

          labels.setAtIJK(i, j, k, segment && first + segment - 1);
        }
      }
    }
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      'mask'
    );
    await expectLabels(panes, 'after an edit');

    // A plane that lies along no axis takes the nearest voxel of each pixel.
    panes.forEach((pane, index) =>
      pane.setViewState({
        orientation: {
          viewPlaneNormal: [
            [0.36, 0.48, 0.8],
            [0.8, 0, 0.6],
            [0, 0.6, -0.8],
          ][index] as Types.Point3,
          viewUp: [
            [0.48, 0.64, -0.6],
            [0, 1, 0],
            [0, 0.8, 0.6],
          ][index] as Types.Point3,
        },
      })
    );
    await expectLabels(panes, 'on a tilted plane');
  }
);
