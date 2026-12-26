import { afterEach, beforeEach, expect, test } from 'vitest';
import { init, metaData } from '@cornerstonejs/core';
import {
  createImage,
  type Types as LoaderTypes,
} from '../../packages/dicomImageLoader/src';

// The browser decodes a color JPEG. An image has to hold exactly the samples
// that the browser gives for the file, with their extremes, and show them on its
// canvas. A page that draws the same file by itself says what they are.

const JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
const IMAGE_ID = 'colorJpeg:1';
const BLOCK = 32;
type Color = [number, number, number];

/** Rows of blocks in one color each, which survive the compression. */
const PICTURES: Record<string, Color[][]> = {
  'full range': [
    [
      [0, 0, 0],
      [255, 255, 255],
      [200, 40, 90],
    ],
    [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ],
  ],
  // The alpha of a canvas, 255, is the highest byte of such a frame.
  dark: [
    [
      [10, 12, 14],
      [30, 20, 10],
    ],
    [
      [22, 22, 22],
      [5, 30, 15],
    ],
  ],
  'low contrast': [
    [
      [90, 110, 120],
      [120, 100, 95],
    ],
    [
      [130, 105, 110],
      [100, 100, 100],
    ],
  ],
};

const metadataProvider = (type: string, imageId: string) =>
  imageId === IMAGE_ID && type === 'imagePixelModule'
    ? {
        rows: 1,
        columns: 1,
        samplesPerPixel: 3,
        photometricInterpretation: 'YBR_FULL_422',
        planarConfiguration: 0,
        bitsAllocated: 8,
        bitsStored: 8,
        highBit: 7,
        pixelRepresentation: 0,
      }
    : undefined;

beforeEach(() => {
  init();
  metaData.addProvider(metadataProvider, 10000);
});

afterEach(() => metaData.removeProvider(metadataProvider));

async function compress(rows: Color[][]) {
  const canvas = document.createElement('canvas');
  canvas.width = rows[0].length * BLOCK;
  canvas.height = rows.length * BLOCK;
  const context = canvas.getContext('2d');

  rows.forEach((colors, y) =>
    colors.forEach((color, x) => {
      context.fillStyle = `rgb(${color.join()})`;
      context.fillRect(x * BLOCK, y * BLOCK, BLOCK, BLOCK);
    })
  );

  const blob = await new Promise<Blob>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 1)
  );

  return new Uint8Array(await blob.arrayBuffer());
}

/** A color profile of sRGB in which red and green have changed places. */
function swappedProfile() {
  const xyz = (...values: number[]) => {
    const view = new DataView(new ArrayBuffer(20));
    view.setUint32(0, 0x58595a20); // 'XYZ '
    values.forEach((value, i) =>
      view.setInt32(8 + 4 * i, Math.round(value * 65536))
    );

    return new Uint8Array(view.buffer);
  };
  const text = (type: string, value: string) =>
    Uint8Array.from(
      type === 'desc'
        ? [
            ...ascii('desc'),
            ...[0, 0, 0, 0, 0, 0, 0, value.length + 1],
            ...ascii(value),
            ...new Array(1 + 78 + 3).fill(0),
          ]
        : [...ascii('text'), 0, 0, 0, 0, ...ascii(value), 0]
    );
  // One gamma of 2.2 for all three colors
  const gamma = Uint8Array.from([
    ...ascii('curv'),
    ...[0, 0, 0, 0, 0, 0, 0, 1, 2, 51, 0, 0],
  ]);
  const red = xyz(0.436, 0.2225, 0.0139);
  const green = xyz(0.3851, 0.7169, 0.0971);
  const tags: [string, Uint8Array][] = [
    ['desc', text('desc', 'swapped')],
    ['cprt', text('text', 'none')],
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', green],
    ['gXYZ', red],
    ['bXYZ', xyz(0.1431, 0.0606, 0.7141)],
    ['rTRC', gamma],
    ['gTRC', gamma],
    ['bTRC', gamma],
  ];
  const aligned = (length: number) => Math.ceil(length / 4) * 4;
  const start = 128 + 4 + 12 * tags.length;
  const size = tags.reduce((sum, [, tag]) => sum + aligned(tag.length), start);
  const profile = new Uint8Array(size);
  const view = new DataView(profile.buffer);

  view.setUint32(0, size);
  view.setUint32(8, 0x02100000);
  profile.set(ascii('mntrRGB XYZ '), 12);
  [2026, 1, 1].forEach((part, i) => view.setUint16(24 + 2 * i, part));
  profile.set(ascii('acsp'), 36);
  profile.set(xyz(0.9642, 1, 0.8249).subarray(8), 68);
  view.setUint32(128, tags.length);

  let offset = start;
  tags.forEach(([name, tag], i) => {
    profile.set(ascii(name), 132 + 12 * i);
    view.setUint32(136 + 12 * i, offset);
    view.setUint32(140 + 12 * i, tag.length);
    profile.set(tag, offset);
    offset += aligned(tag.length);
  });

  return profile;
}

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** Puts a color profile into a JPEG, in place of one that it has. */
function withProfile(jpeg: Uint8Array, profile: Uint8Array) {
  const segments: Uint8Array[] = [];
  let at = 2;

  // Up to the start of the scan
  while (jpeg[at + 1] !== 0xda) {
    const length = 2 + jpeg[at + 2] * 256 + jpeg[at + 3];

    if (jpeg[at + 1] !== 0xe2) {
      segments.push(jpeg.subarray(at, at + length));
    }
    at += length;
  }

  const body = [...ascii('ICC_PROFILE'), 0, 1, 1, ...profile];
  const length = body.length + 2;

  return new Uint8Array([
    ...[0xff, 0xd8],
    ...[0xff, 0xe2, length >> 8, length & 255, ...body],
    ...segments.flatMap((segment) => Array.from(segment)),
    ...jpeg.subarray(at),
  ]);
}

/** The samples that the browser gives for a file. */
async function decodeByPage(jpeg: Uint8Array) {
  const image = new Image();
  const url = URL.createObjectURL(
    new Blob([jpeg as BlobPart], { type: 'image/jpeg' })
  );

  image.src = url;
  await image.decode();
  URL.revokeObjectURL(url);

  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d').drawImage(image, 0, 0);

  return samplesOn(canvas);
}

const samplesOn = (canvas: HTMLCanvasElement) =>
  Array.from(
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
  );
const withoutAlpha = (samples: number[]) =>
  samples.filter((_, index) => index % 4 !== 3);
const extremesOf = (samples: number[]) =>
  samples.reduce(
    ([min, max], sample) => [Math.min(min, sample), Math.max(max, sample)],
    [Infinity, -Infinity]
  );

/** The color in the middle of a block. */
const colorAt = (samples: number[], width: number, x: number, y: number) => {
  const pixel = (y + 0.5) * BLOCK * width + (x + 0.5) * BLOCK;

  return samples.slice(4 * pixel, 4 * pixel + 3);
};

async function check(jpeg: Uint8Array, useRGBA: boolean) {
  const samples = await decodeByPage(jpeg);
  const expected = useRGBA ? samples : withoutAlpha(samples);

  const image = (await createImage(IMAGE_ID, jpeg.slice(), JPEG_BASELINE, {
    useRGBA,
  })) as LoaderTypes.DICOMLoaderIImage;

  expect(image.dataType).toBe('Uint8Array');
  expect(Array.from(image.getPixelData())).toEqual(expected);
  expect([image.minPixelValue, image.maxPixelValue]).toEqual(
    extremesOf(expected)
  );
  expect(samplesOn(image.getCanvas())).toEqual(samples);

  return { image, samples };
}

for (const useRGBA of [false, true]) {
  const layout = useRGBA ? 'RGBA' : 'RGB';

  test.each(Object.keys(PICTURES))(
    `a JPEG with these colors gives its ${layout} samples: %s`,
    async (name) => {
      const rows = PICTURES[name];

      const { image, samples } = await check(await compress(rows), useRGBA);

      expect([image.columns, image.rows]).toEqual([
        rows[0].length * BLOCK,
        rows.length * BLOCK,
      ]);
      rows.forEach((colors, y) =>
        colors.forEach((color, x) =>
          colorAt(samples, image.columns, x, y).forEach((sample, i) =>
            expect(Math.abs(sample - color[i])).toBeLessThanOrEqual(3)
          )
        )
      );
    }
  );

  test(`a JPEG with a color profile gives the ${layout} samples that the profile asks for`, async () => {
    const plain = await compress([[[200, 60, 40]]]);

    const { samples } = await check(
      withProfile(plain, swappedProfile()),
      useRGBA
    );

    // The profile takes red for green.
    const [red, green] = colorAt(samples, BLOCK, 0, 0);
    expect(red).toBeLessThan(100);
    expect(green).toBeGreaterThan(160);
  });
}
