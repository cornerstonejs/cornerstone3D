/**
 * @jest-environment node
 */
import { describe, it, expect } from '@jest/globals';
import { createCanvas } from 'canvas';
import {
  renderToCanvasCPU,
  renderToImageDataCPU,
  VoxelManager,
} from '../../src/utilities';
import { VOILUTFunctionType } from '../../src/enums';
import { setCanvasCreator } from '../../src/RenderingEngine/helpers/getOrCreateCanvas';

const rows = 16;
const columns = 64;

function createImage(overrides = {}) {
  const pixelData = new Uint16Array(rows * columns);
  pixelData.forEach((_, i) => (pixelData[i] = (i % columns) * 4));
  return withPixelData(pixelData, {
    minPixelValue: 0,
    maxPixelValue: 252,
    windowCenter: 100,
    windowWidth: 80,
    ...overrides,
  });
}

function withPixelData(pixelData, overrides) {
  const numberOfComponents = overrides.numberOfComponents ?? 1;
  return {
    imageId: 'test:renderToImageDataCPU',
    slope: 1,
    intercept: 0,
    voiLUTFunction: VOILUTFunctionType.LINEAR,
    getPixelData: () => pixelData,
    rows,
    columns,
    height: rows,
    width: columns,
    numberOfComponents,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    invert: false,
    color: false,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixelData,
      numberOfComponents,
    }),
    ...overrides,
  };
}

function createColorImage() {
  const pixelData = new Uint8Array(rows * columns * 3);
  pixelData.forEach((_, i) => (pixelData[i] = (i * 7) % 256));
  return withPixelData(pixelData, {
    color: true,
    numberOfComponents: 3,
    minPixelValue: 0,
    maxPixelValue: 255,
    windowCenter: 100,
    windowWidth: 200,
  });
}

function createPTImage() {
  // SUV values, as a pre-scaled PET image from the image loader.
  const pixelData = new Float32Array(rows * columns);
  pixelData.forEach((_, i) => (pixelData[i] = (i % columns) * 0.1));
  return withPixelData(pixelData, {
    minPixelValue: 0,
    maxPixelValue: 6.3,
    isPreScaled: true,
    preScale: { scaled: true, scalingParameters: { modality: 'PT' } },
  });
}

async function renderCanvasData(image, modality) {
  setCanvasCreator(createCanvas);
  const canvas = createCanvas(columns, rows);
  await renderToCanvasCPU(canvas, image, modality);
  return Array.from(
    canvas.getContext('2d').getImageData(0, 0, columns, rows).data
  );
}

describe('renderToImageDataCPU', () => {
  it('runs with no DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');

    const { data, width, height } = renderToImageDataCPU(createImage());

    expect(width).toBe(columns);
    expect(height).toBe(rows);
    expect(data.length).toBe(rows * columns * 4);
    // Below the window is black, above the window is white.
    expect(Array.from(data.slice(0, 4))).toEqual([0, 0, 0, 255]);
    const last = (columns - 1) * 4;
    expect(Array.from(data.slice(last, last + 4))).toEqual([
      255, 255, 255, 255,
    ]);
  });

  it.each([
    ['a windowed grayscale image', () => createImage()],
    ['an RGB color image', createColorImage],
    ['a colormap image', () => createImage({ colormap: 'hsv' })],
  ])('gives the same pixels as renderToCanvasCPU for %s', async (_, create) => {
    const expected = await renderCanvasData(create());

    const { data } = renderToImageDataCPU(create());

    expect(Array.from(data)).toEqual(expected);
  });

  it('gives the same pixels as renderToCanvasCPU for a pre-scaled PT image', async () => {
    const expected = await renderCanvasData(createPTImage(), 'PT');

    const { data } = renderToImageDataCPU(createPTImage(), { modality: 'PT' });

    expect(Array.from(data)).toEqual(expected);
  });

  it('uses the PET window for a pre-scaled PT image with no modality option', () => {
    const { data } = renderToImageDataCPU(createPTImage());

    const withOption = renderToImageDataCPU(createPTImage(), {
      modality: 'PT',
    }).data;
    expect(Array.from(data)).toEqual(Array.from(withOption));
    expect(data.some((value, i) => i % 4 !== 3 && value > 0)).toBe(true);
  });

  it('does not apply the rescale again to a pre-scaled image', () => {
    // A CT image in HU, as the image loader gives it, with no isPreScaled.
    const pixelData = new Int16Array(rows * columns);
    pixelData.forEach((_, i) => (pixelData[i] = (i % columns) * 7 - 200));
    const ct = (overrides) =>
      withPixelData(pixelData, {
        minPixelValue: -200,
        maxPixelValue: 241,
        intercept: -1024,
        windowCenter: 40,
        windowWidth: 400,
        ...overrides,
      });

    const { data } = renderToImageDataCPU(ct({ preScale: { scaled: true } }));

    const expected = renderToImageDataCPU(ct({ isPreScaled: true })).data;
    expect(Array.from(data)).toEqual(Array.from(expected));
    expect(data.some((value, i) => i % 4 !== 3 && value > 0)).toBe(true);
  });

  it('renders the same image twice when the image has no window', () => {
    const image = createImage({
      windowCenter: undefined,
      windowWidth: undefined,
    });

    const first = renderToImageDataCPU(image).data;
    const second = renderToImageDataCPU(image).data;

    expect(Array.from(second)).toEqual(Array.from(first));
  });

  it('keeps the default for an undefined viewport value', () => {
    // MONOCHROME1: the default viewport inverts the image.
    const image = createImage({ invert: true });

    const { data } = renderToImageDataCPU(image, {
      viewport: { invert: undefined, voi: undefined },
    });

    expect(Array.from(data)).toEqual(
      Array.from(renderToImageDataCPU(image).data)
    );
  });

  it('keeps the window of the image for a partial viewport.voi', () => {
    const { data } = renderToImageDataCPU(createColorImage(), {
      viewport: { voi: { voiLUTFunction: 'LINEAR' } },
    });

    expect(Array.from(data)).toEqual(
      Array.from(renderToImageDataCPU(createColorImage()).data)
    );
  });

  it('gives the canvas pixels within 1 for an RGBA image with an alpha below 255', async () => {
    const create = () => {
      const pixelData = new Uint8Array(rows * columns * 4);
      pixelData.forEach((_, i) => (pixelData[i] = (i * 7) % 256));
      return withPixelData(pixelData, {
        color: true,
        rgba: true,
        numberOfComponents: 4,
        minPixelValue: 0,
        maxPixelValue: 255,
        windowCenter: 128,
        windowWidth: 256,
      });
    };
    const expected = await renderCanvasData(create());

    const { data } = renderToImageDataCPU(create());

    data.forEach((value, i) => {
      if (i % 4 === 3) {
        expect(value).toBe(255);
      } else {
        expect(Math.abs(value - expected[i])).toBeLessThanOrEqual(1);
      }
    });
  });

  it('does not change the options, so a repeated call gives the same pixels', () => {
    const options = { viewport: { voi: { voiLUTFunction: 'LINEAR' } } };
    const before = JSON.stringify(options);

    const first = renderToImageDataCPU(createImage(), options).data;
    const second = renderToImageDataCPU(createImage(), options).data;

    expect(JSON.stringify(options)).toBe(before);
    expect(Array.from(second)).toEqual(Array.from(first));
  });

  it('crops to viewport.displayedArea, with black outside the image', () => {
    // A wide window, so that each column has a different gray value.
    const voi = { windowWidth: 512, windowCenter: 256 };
    const full = renderToImageDataCPU(createImage(), {
      viewport: { voi },
    }).data;
    const fullPixel = (x, y) =>
      Array.from(full.slice((y * columns + x) * 4, (y * columns + x + 1) * 4));

    // Columns 60..65 and rows 1..2 (0-based); columns 64 and 65 are outside.
    const { data, width, height } = renderToImageDataCPU(createImage(), {
      viewport: {
        voi,
        displayedArea: {
          tlhc: { x: 61, y: 2 },
          brhc: { x: 66, y: 3 },
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          presentationSizeMode: 'NONE',
        },
      },
    });

    expect([width, height]).toEqual([6, 2]);
    const pixel = (x, y) =>
      Array.from(data.slice((y * width + x) * 4, (y * width + x + 1) * 4));
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 4; x++) {
        expect(pixel(x, y)).toEqual(fullPixel(60 + x, 1 + y));
      }
      expect(pixel(4, y)).toEqual([0, 0, 0, 255]);
      expect(pixel(5, y)).toEqual([0, 0, 0, 255]);
    }
  });

  it('throws for an empty or incomplete displayedArea', () => {
    const displayedArea = {
      tlhc: { x: 5, y: 1 },
      brhc: { x: 4, y: 1 },
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      presentationSizeMode: 'NONE',
    };

    expect(() =>
      renderToImageDataCPU(createImage(), { viewport: { displayedArea } })
    ).toThrow(/displayedArea/);
    expect(() =>
      renderToImageDataCPU(createImage(), {
        viewport: { displayedArea: { tlhc: { x: 1, y: 1 } } },
      })
    ).toThrow(/displayedArea/);
  });
});

// The public 5.29.5 renderer produced these RGBA samples in Chromium.
// Keep this check independent of the other CPU drawing path.
describe('5.29.5 grayscale pixel outputs', () => {
  it.each([
    ['linear', {}, [0, 0, 0, 51, 153, 204, 255, 255]],
    ['zero width', { windowWidth: 0 }, [0, 0, 0, 0, 128, 255, 255, 255]],
    ['inverted', { invert: true }, [255, 255, 255, 204, 102, 51, 0, 0]],
    [
      'sigmoid',
      { voiLUTFunction: 'SIGMOID' },
      [9, 17, 30, 53, 128, 168, 238, 246],
    ],
    [
      'sequence',
      {
        voiLUT: {
          firstValueMapped: 0,
          numBitsPerEntry: 8,
          lut: [0, 10, 20, 35, 48, 61, 95, 132, 178, 212, 230],
        },
      },
      [0, 0, 0, 20, 95, 178, 230, 230],
    ],
  ])('%s', (_, changes, expected) => {
    const source = new Uint16Array([0, 1, 2, 3, 5, 6, 9, 10]);
    const image = withPixelData(source, {
      width: 8,
      columns: 8,
      height: 1,
      rows: 1,
      voxelManager: VoxelManager.createImageVoxelManager({
        width: 8,
        height: 1,
        scalarData: source,
        numberOfComponents: 1,
      }),
      minPixelValue: 0,
      maxPixelValue: 10,
      windowCenter: 5,
      windowWidth: 6,
      ...changes,
    });
    const result = renderToImageDataCPU(image);
    expect(Array.from(result.data)).toEqual(
      expected.flatMap((v) => [v, v, v, 255])
    );
  });
});

describe('fractional CPU rendering', () => {
  it('renders every half step in a pre-scaled MR ramp', async () => {
    const pixels = new Float32Array(rows * columns);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i % 9) * 0.5 - 2;
    const image = withPixelData(pixels, {
      minPixelValue: -2,
      maxPixelValue: 2,
      windowCenter: 0.5,
      windowWidth: 5,
      isPreScaled: true,
    });
    const { data } = renderToImageDataCPU(image);
    expect(Array.from(data.filter((_, i) => i % 4 === 0).slice(0, 9))).toEqual([
      0, 32, 64, 96, 128, 159, 191, 223, 255,
    ]);
    expect(await renderCanvasData(image, 'MR')).toEqual(Array.from(data));
  });
  it('uses a nonzero first modality LUT input and clamps beyond both ends', () => {
    const pixels = new Uint16Array(rows * columns);
    pixels.set([99, 100, 101, 102, 103]);
    const image = withPixelData(pixels, {
      minPixelValue: 99,
      maxPixelValue: 103,
      windowCenter: 50.5,
      windowWidth: 101,
      modalityLUT: {
        firstValueMapped: 100,
        numBitsPerEntry: 8,
        lut: [0, 50, 100],
      },
    });
    const { data } = renderToImageDataCPU(image);
    expect(Array.from(data.filter((_, i) => i % 4 === 0).slice(0, 5))).toEqual([
      0, 0, 128, 255, 255,
    ]);
  });
  it('preserves a width-one color threshold at 100', () => {
    const pixels = new Float32Array(rows * columns * 3);
    pixels.set([99.5, 100, 100.5]);
    const image = withPixelData(pixels, {
      color: true,
      numberOfComponents: 3,
      minPixelValue: 0,
      maxPixelValue: 101,
      windowCenter: 100.5,
      windowWidth: 1,
    });
    const { data } = renderToImageDataCPU(image);
    expect(Array.from(data.slice(0, 4))).toEqual([0, 0, 255, 255]);
  });
});
