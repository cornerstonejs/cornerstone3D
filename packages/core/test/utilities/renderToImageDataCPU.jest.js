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

  it('renders the same image twice with renderToCanvasCPU when the image has no window', async () => {
    const image = createImage({
      windowCenter: undefined,
      windowWidth: undefined,
    });

    const first = await renderCanvasData(image);
    const second = await renderCanvasData(image);

    expect(second).toEqual(first);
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

  it('throws for an empty displayedArea', () => {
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
  });
});
