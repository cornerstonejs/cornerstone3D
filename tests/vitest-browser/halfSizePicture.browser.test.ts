import { afterEach, expect, test, vi } from 'vitest';
import {
  displaySetRegistry,
  Enums,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import {
  createPlanarViewport,
  registerOrientedSeries,
  renderAndWait,
  type OrientedSeries,
  type PlanarViewportContext,
} from './harness';

// While a view moves, the CPU backend lets the canvas reduce the picture. At
// half the size every canvas pixel lies between four pixels of the image, so a
// millionth of a pixel shows: in Safari in the first row and column, in Chrome
// and Firefox everywhere.

const { InterpolationType, OrientationAxis } = Enums;
const SIZE = 128;
const PANE = { width: 101, height: 64 };
const PANS: Types.Point2[] = [
  [7, 5],
  [-3, 2],
  [0, 0],
];

let ctx: PlanarViewportContext;
let series: OrientedSeries | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  ctx?.cleanup();
  series?.unregister();
  series = undefined;
});

/** One pixel of four is white, the last one in both directions. */
const greyAt = (column: number, row: number) =>
  column % 2 && row % 2 ? 255 : 0;

function registerVolume(
  name: string,
  spacing: Types.Point3,
  origin: Types.Point3
) {
  const volumeId = `local:${name}`;

  volumeLoader.createLocalVolume(volumeId, {
    scalarData: Int16Array.from({ length: SIZE * SIZE * 5 }, (_, index) =>
      greyAt(index % SIZE, Math.floor(index / SIZE) % SIZE)
    ),
    dimensions: [SIZE, SIZE, 5],
    spacing,
    origin,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: 'CT',
      FrameOfReferenceUID: `frame-${name}`,
      PhotometricInterpretation: 'MONOCHROME2',
      BitsAllocated: 16,
      BitsStored: 16,
      HighBit: 15,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [spacing[1], spacing[0]],
      Rows: SIZE,
      Columns: SIZE,
      VOILUTFunction: 'LINEAR',
      PixelRepresentation: 1,
      SamplesPerPixel: 1,
      voiLut: [{ windowWidth: 255, windowCenter: 128 }],
    },
  });
  displaySetRegistry.add(name, { volumeId });
}

// Not for a tilted series: its images keep their directions in 32 bits, and
// their corners are not exactly on a pixel. They keep their place.
test.each([
  ['stack', 1, [0, 0, 0]],
  ['stack', 0.488281, [-3.137, 41.913, 7.1]],
  ['stack', 0.05, [101.77, -63.21, 1200.4]],
  ['volume', 1, [0, 0, 0]],
  ['volume', 0.488281, [-3.137, 41.913, 7.1]],
  ['volume', 0.05, [101.77, -63.21, 1200.4]],
] as [string, number, Types.Point3][])(
  'the moving picture of a %s at half its size is the mean of the pixels around each point, with pixels of %f mm',
  async (kind, mm, origin) => {
    const displaySetId = `half-${kind}-${mm}`;
    const spacing: Types.Point3 = [mm, mm, 1];

    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      orientation: kind === 'volume' ? OrientationAxis.AXIAL : undefined,
      ...PANE,
    });

    if (kind === 'volume') {
      registerVolume(displaySetId, spacing, origin);
    } else {
      series = registerOrientedSeries({
        name: displaySetId,
        dimensions: [SIZE, SIZE, 5],
        spacing,
        origin,
        value: greyAt,
      });
    }

    const { viewport, element } = ctx;

    await viewport.setDisplaySets({
      displaySetId,
      options: { renderBackend: 'cpu' },
    });
    viewport.setDisplaySetAppearance(displaySetId, {
      interpolationType: InterpolationType.LINEAR,
      voiRange: { lower: 0, upper: 255 },
    });
    viewport.setPan([1, 1]);
    await renderAndWait(element, viewport);

    for (const [x, y] of PANS) {
      const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage');

      viewport.setPan([x, y]);
      await renderAndWait(element, viewport);

      // The picture of the move, and not yet the exact one of a view at rest.
      expect(
        draw.mock.calls.map(([source]) => (source as HTMLCanvasElement).width)
      ).toContain(SIZE);
      draw.mockRestore();

      const left = Math.ceil((PANE.width - SIZE / 2) / 2 + x);
      const { data } = viewport
        .getCanvas()
        .getContext('2d')
        .getImageData(left, y, SIZE / 2 - 1, PANE.height - y);
      const greys = data.filter((_, index) => index % 4 === 0);

      // 63.75, which the browsers round differently.
      expect(
        greys.filter((grey) => grey !== 63 && grey !== 64),
        `at ${x}, ${y}`
      ).toHaveLength(0);
    }
  }
);

// Safari skips pixels of a slice that lies exactly along the canvas at less than
// half its size, so such a slice may not be made exact.
test.each([1, 0.7, 0.05])(
  'the moving picture of a tilted stack at a quarter of its size skips no pixels, with pixels of %f mm',
  async (mm) => {
    const displaySetId = `quarter-${mm}`;
    const { cos, sin } = Math;

    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      width: 71,
      height: SIZE / 4,
    });
    // Black and white columns in turn: grey between two of them.
    series = registerOrientedSeries({
      name: displaySetId,
      dimensions: [SIZE, SIZE, 5],
      spacing: [mm, mm, 1],
      origin: [12.35, -187.4, 95.5],
      rowCosines: [cos(0.3), sin(0.3) * cos(0.2), sin(0.3) * sin(0.2)],
      columnCosines: [-sin(0.3), cos(0.3) * cos(0.2), cos(0.3) * sin(0.2)],
      value: (column) => (column % 2 ? 255 : 0),
    });

    const { viewport, element } = ctx;

    await viewport.setDisplaySets({
      displaySetId,
      options: { renderBackend: 'cpu' },
    });
    viewport.setDisplaySetAppearance(displaySetId, {
      interpolationType: InterpolationType.LINEAR,
      voiRange: { lower: 0, upper: 255 },
    });
    viewport.setPan([1, 1]);
    await renderAndWait(element, viewport);

    for (const [x, y] of PANS) {
      viewport.setPan([x, y]);
      await renderAndWait(element, viewport);

      // Without the first and last column and row.
      const { data } = viewport
        .getCanvas()
        .getContext('2d')
        .getImageData(Math.ceil((71 - SIZE / 4) / 2 + x) + 1, y + 1, 28, 24);
      const greys = data.filter((_, index) => index % 4 === 0);

      expect(Math.min(...greys), `at ${x}, ${y}`).toBeGreaterThan(100);
      expect(Math.max(...greys), `at ${x}, ${y}`).toBeLessThan(155);
    }
  }
);
