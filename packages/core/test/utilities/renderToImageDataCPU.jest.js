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

function createImage() {
  const pixelData = new Uint16Array(rows * columns);
  pixelData.forEach((_, i) => (pixelData[i] = (i % columns) * 4));
  return {
    imageId: 'test:renderToImageDataCPU',
    minPixelValue: 0,
    maxPixelValue: 252,
    slope: 1,
    intercept: 0,
    windowCenter: 100,
    windowWidth: 80,
    voiLUTFunction: VOILUTFunctionType.LINEAR,
    getPixelData: () => pixelData,
    rows,
    columns,
    height: rows,
    width: columns,
    numberOfComponents: 1,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    invert: false,
    color: false,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixelData,
      numberOfComponents: 1,
    }),
  };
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

  it('gives the same pixels as renderToCanvasCPU for a windowed grayscale image', async () => {
    setCanvasCreator(createCanvas);
    const canvas = createCanvas(columns, rows);
    await renderToCanvasCPU(canvas, createImage());
    const expected = canvas.getContext('2d').getImageData(0, 0, columns, rows);

    const { data } = renderToImageDataCPU(createImage());

    expect(Array.from(data)).toEqual(Array.from(expected.data));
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
});
