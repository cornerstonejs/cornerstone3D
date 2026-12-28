/* eslint-disable @typescript-eslint/no-explicit-any */
import { metaData } from '@cornerstonejs/core';

import createImage from '../imageLoader/createImage';
import getImageFrame from '../imageLoader/getImageFrame';
import decodeImageFrame from '../imageLoader/decodeImageFrame';
import type { DICOMLoaderIImage } from '../types';

jest.mock('../imageLoader/getImageFrame');
jest.mock('../imageLoader/decodeImageFrame');

const IMAGE_ID = 'test:modality-lut';
const XA_IMAGE = '1.2.840.10008.5.1.4.1.1.12.1';
const DX_IMAGE = '1.2.840.10008.5.1.4.1.1.1.1';

describe('createImage with a Modality LUT Sequence', () => {
  let modalityLutModule: any;
  let voiLutModule: any;
  let sopClassUID: string;
  let stored: any;
  let preScale: any;

  const provider = (type: string, imageId: string) =>
    imageId === IMAGE_ID
      ? {
          modalityLutModule,
          voiLutModule,
          sopCommonModule: { sopClassUID },
          generalSeriesModule: { modality: 'DX' },
          imagePlaneModule: {},
          calibrationModule: {},
        }[type]
      : undefined;

  beforeEach(() => {
    sopClassUID = DX_IMAGE;
    voiLutModule = { windowCenter: [128], windowWidth: [256] };
    preScale = undefined;
    (getImageFrame as jest.Mock).mockImplementation(() => ({
      imageId: IMAGE_ID,
      rows: 1,
      columns: stored.length,
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: stored instanceof Int16Array ? 1 : 0,
    }));
    (decodeImageFrame as jest.Mock).mockImplementation(async (imageFrame) => ({
      ...imageFrame,
      pixelData: stored,
      smallestPixelValue: Math.min(...stored),
      largestPixelValue: Math.max(...stored),
      preScale,
    }));
    metaData.addProvider(provider, 10000);
  });

  afterEach(() => {
    metaData.removeProvider(provider);
    jest.resetAllMocks();
  });

  const load = (options: any = {}) =>
    createImage(
      IMAGE_ID,
      new Uint8Array(2),
      '1.2.840.10008.1.2.1',
      options
    ) as Promise<DICOMLoaderIImage>;

  const setTable = (firstValueMapped: number, lut: number[]) => {
    modalityLutModule = {
      modalityLUTSequence: [
        { id: '1', firstValueMapped, numBitsPerEntry: 16, lut },
      ],
    };
  };

  it.each([
    [
      'first value 0',
      0,
      [70, 60, 50],
      Uint16Array.of(0, 1, 2, 3),
      [70, 60, 50, 50],
    ],
    [
      'first value 100',
      100,
      [60, 120, 240],
      Uint16Array.of(98, 99, 100, 101, 102, 105),
      [60, 60, 60, 120, 240, 240],
    ],
    [
      'a negative first value',
      -2,
      [1000, 2000, 3000],
      Int16Array.of(-3, -2, -1, 0, 1),
      [1000, 1000, 2000, 3000, 3000],
    ],
    [
      'entries above the range of the stored type',
      -1,
      [0, 40000, 65535],
      Int16Array.of(-1, 0, 1),
      [0, 40000, 65535],
    ],
  ])(
    'gives the modality values of the table: %s',
    async (_name, first, table, pixels, expected) => {
      stored = pixels;
      setTable(first, table);

      const image = await load();

      expect(Array.from(image.getPixelData())).toEqual(expected);
      expect(Array.from(image.voxelManager.getScalarData() as any)).toEqual(
        expected
      );
      expect(image.minPixelValue).toBe(Math.min(...expected));
      expect(image.maxPixelValue).toBe(Math.max(...expected));
      expect(image.dataType).toBe(image.getPixelData().constructor.name);
    }
  );

  it('leaves nothing on the image that would map the values again', async () => {
    stored = Uint16Array.of(100, 101);
    setTable(100, [60, 120]);
    Object.assign(modalityLutModule, { rescaleSlope: 2, rescaleIntercept: 5 });

    const image = await load();

    expect(Array.from(image.getPixelData())).toEqual([60, 120]);
    expect(image.modalityLUT).toBeUndefined();
    expect([image.slope, image.intercept]).toEqual([1, 0]);
    expect(Array.from(stored)).toEqual([100, 101]);
  });

  it('takes the default window from the modality values', async () => {
    stored = Uint16Array.of(0, 1, 2);
    voiLutModule = {};
    setTable(0, [1000, 1500, 2000]);

    const { windowCenter, windowWidth } = await load();
    const center = Number(windowCenter);
    const width = Number(windowWidth);

    expect(center - width / 2).toBeGreaterThanOrEqual(999);
    expect(center + width / 2).toBeLessThanOrEqual(2001);
  });

  it('writes the modality values to the buffer of the caller', async () => {
    stored = Uint16Array.of(100, 101, 102);
    setTable(100, [60, 120, 240]);

    for (const Buffer of [ArrayBuffer, SharedArrayBuffer]) {
      const arrayBuffer = new Buffer(6);
      const image = await load({
        targetBuffer: { type: 'Uint16Array', arrayBuffer, length: 3 },
      });

      expect(Array.from(new Uint16Array(arrayBuffer))).toEqual([60, 120, 240]);
      expect(image.getPixelData()).toBeInstanceOf(Uint16Array);
    }
  });

  it('gives the type that a volume asked for', async () => {
    stored = Int16Array.of(0, 1);
    setTable(0, [5, 6]);

    const image = await load({ targetBuffer: { type: 'Float32Array' } });

    expect(image.getPixelData()).toBeInstanceOf(Float32Array);
    expect(Array.from(image.getPixelData())).toEqual([5, 6]);
  });

  it('keeps the values of an image whose table is not for display', async () => {
    stored = Uint16Array.of(100, 101);
    sopClassUID = XA_IMAGE;
    setTable(100, [60, 120]);

    const image = await load();

    expect(Array.from(image.getPixelData())).toEqual([100, 101]);
    expect(image.modalityLUT).toBeUndefined();
  });

  it('gives the stored values and the table to a caller that asks for no scaling', async () => {
    stored = Uint16Array.of(100, 101);
    setTable(100, [60, 120]);

    const image = await load({ preScale: { enabled: false } });

    expect(Array.from(image.getPixelData())).toEqual([100, 101]);
    expect(image.modalityLUT.lut).toEqual([60, 120]);
    expect(image.preScale.enabled).toBe(false);
  });

  it('does not map values that were rescaled already', async () => {
    stored = Int16Array.of(-1000, 40);
    preScale = { enabled: true, scaled: true };
    setTable(0, [60, 120]);

    const image = await load();

    expect(Array.from(image.getPixelData())).toEqual([-1000, 40]);
  });
});
