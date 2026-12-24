/**
 * The web image loader of the webLoader example, which applications copy. The
 * cache keeps its image objects, so they must hold the RGB pixels and nothing
 * of the decoded file (#1758).
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { createCanvas } from 'canvas';

import cache from '../src/cache/cache';
import * as imageLoader from '../src/loaders/imageLoader';
import registerWebImageLoader from '../examples/webLoader/registerWebImageLoader';

const rows = 3;
const columns = 5;
const color = [200, 40, 90];
const pixels = Array.from({ length: rows * columns }, () => color).flat();

describe('the web image loader of the example', () => {
  const { createImageBitmap, XMLHttpRequest } = globalThis;
  let bitmaps;
  let canvases;

  beforeEach(() => {
    bitmaps = [];
    canvases = [];
    globalThis.createImageBitmap = jest.fn(async () => {
      const bitmap = createCanvas(columns, rows);
      const context = bitmap.getContext('2d');
      context.fillStyle = `rgb(${color})`;
      context.fillRect(0, 0, columns, rows);
      bitmap.close = jest.fn();
      bitmaps.push(bitmap);
      return bitmap;
    });
    globalThis.XMLHttpRequest = class {
      open() {}
      abort() {}
      send() {
        this.response = new ArrayBuffer(4);
        setTimeout(() => this.onload());
      }
    };
    const create = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((name) => {
      const element = name === 'canvas' ? createCanvas(1, 1) : create(name);
      canvases.push(element);
      return element;
    });
    registerWebImageLoader(imageLoader);
  });

  afterEach(() => {
    globalThis.createImageBitmap = createImageBitmap;
    globalThis.XMLHttpRequest = XMLHttpRequest;
    jest.restoreAllMocks();
    imageLoader.unregisterAllImageLoaders();
    cache.purgeCache();
  });

  it('keeps the RGB pixels, and frees the decoded image and its canvas', async () => {
    const image = await imageLoader.loadAndCacheImage('web:a.png');

    expect(Array.from(image.getPixelData())).toEqual(pixels);
    expect(image.sizeInBytes).toBe(pixels.length);
    expect(bitmaps).toHaveLength(1);
    expect(bitmaps[0].close).toHaveBeenCalledTimes(1);
    expect(canvases.map(({ width, height }) => width * height)).toEqual([0]);
    // Nothing on the cached image can reach the decoded file.
    expect(image.getCanvas).toBeUndefined();
    expect(image.getImage).toBeUndefined();
  });

  it('writes the pixels into the buffer of a volume', async () => {
    const arrayBuffer = new ArrayBuffer(pixels.length + 4);
    await imageLoader.loadImage('web:a.png', {
      targetBuffer: { arrayBuffer, offset: 4, length: pixels.length },
    });

    expect(Array.from(new Uint8Array(arrayBuffer))).toEqual([
      0,
      0,
      0,
      0,
      ...pixels,
    ]);
  });

  it('rejects a file that the browser cannot decode', async () => {
    globalThis.createImageBitmap.mockRejectedValueOnce(new Error('no image'));

    await expect(imageLoader.loadImage('web:a.txt')).rejects.toThrow(
      'no image'
    );
  });
});
