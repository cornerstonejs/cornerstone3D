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
});
