import { metaData } from '@cornerstonejs/core';
import { decodeImageFrame } from '../decodeImageFrameWorker';
import getImageFrame from '../imageLoader/getImageFrame';

// The codecs return the samples that a test gives them.
let mockCodecSamples;
function mockCodec() {
  return {
    __esModule: true,
    default: jest.fn(async (first, second) => ({
      ...(ArrayBuffer.isView(first) ? second : first),
      pixelData: mockCodecSamples.slice(),
    })),
  };
}
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => mockCodec());
jest.mock('../shared/decoders/decodeJPEGBaseline12Bit-js', () => mockCodec());
jest.mock('../shared/decoders/decodeJPEGLossless', () => mockCodec());
jest.mock('../shared/decoders/decodeJPEGLS', () => mockCodec());
jest.mock('../shared/decoders/decodeJPEG2000', () => mockCodec());
jest.mock('../shared/decoders/decodeHTJ2K', () => mockCodec());
jest.mock('../shared/decoders/decodeJPEGXL', () => mockCodec());

const LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const BIG_ENDIAN = '1.2.840.10008.1.2.2';
const RLE = '1.2.840.10008.1.2.5';

const bytesOf = (samples) => new Uint8Array(samples.buffer);

async function decode(
  bytes: Uint8Array,
  overrides = {},
  transferSyntax = LITTLE_ENDIAN,
  preScale = { enabled: false }
) {
  const frame = {
    rows: 1,
    columns: 3,
    samplesPerPixel: 1,
    bitsAllocated: 16,
    bitsStored: 14,
    highBit: 13,
    pixelRepresentation: 0,
    photometricInterpretation: 'MONOCHROME2',
    ...overrides,
  };
  return decodeImageFrame(frame, transferSyntax, bytes, {}, { preScale });
}

/** An RLE frame of 16 bit samples: the high bytes, then the low bytes. */
function rle16(samples: number[]) {
  const header = new Uint32Array(16);
  const segment = samples.length + 1;
  header.set([2, 64, 64 + segment]);
  return new Uint8Array([
    ...bytesOf(header),
    samples.length - 1,
    ...samples.map((v) => v >> 8),
    samples.length - 1,
    ...samples.map((v) => v & 0xff),
  ]);
}

describe('bits outside the stored field of a grayscale frame', () => {
  const stray = [32768, 41249, 65343];
  const stored = [0, 8481, 16191];

  it.each([
    ['little endian', LITTLE_ENDIAN, bytesOf(Uint16Array.from(stray))],
    [
      'big endian',
      BIG_ENDIAN,
      Uint8Array.from(stray.flatMap((v) => [v >> 8, v & 0xff])),
    ],
    ['RLE', RLE, rle16(stray)],
  ])(
    'are removed from unsigned %s samples',
    async (_, transferSyntax, bytes) => {
      const decoded = await decode(bytes, {}, transferSyntax);

      expect(Array.from(decoded.pixelData)).toEqual(stored);
      expect(decoded.smallestPixelValue).toBe(0);
      expect(decoded.largestPixelValue).toBe(16191);
    }
  );

  it('are removed before the rescale, and when High Bit is missing', async () => {
    const decoded = await decode(
      bytesOf(Uint16Array.from(stray)),
      { highBit: undefined },
      LITTLE_ENDIAN,
      {
        enabled: true,
        scalingParameters: {
          rescaleSlope: 2,
          rescaleIntercept: -10,
          modality: 'DX',
        },
      } as never
    );

    expect(Array.from(decoded.pixelData)).toEqual([-10, 16952, 32372]);
  });

  it.each(['57', '70', '80'])(
    'are removed from the exact samples of lossless codec 4.%s',
    async (codec) => {
      mockCodecSamples = Uint16Array.from(stray);
      const decoded = await decode(
        new Uint8Array(2),
        {},
        `1.2.840.10008.1.2.4.${codec}`
      );

      expect(Array.from(decoded.pixelData)).toEqual(stored);
    }
  );

  it('are removed on both sides of a field that High Bit places higher', async () => {
    const field = [0xfff8, 0x4000, 0x8007];
    const unsigned = await decode(bytesOf(Uint16Array.from(field)), {
      bitsStored: 12,
      highBit: 14,
    });
    const signed = await decode(bytesOf(Uint16Array.from(field)), {
      bitsStored: 12,
      highBit: 14,
      pixelRepresentation: 1,
    });

    expect(Array.from(unsigned.pixelData)).toEqual([4095, 2048, 0]);
    expect(Array.from(signed.pixelData)).toEqual([-1, -2048, 0]);
  });

  it('shifts the bytes of the caller once, however often they are decoded', async () => {
    const bytes = bytesOf(Uint16Array.from([0xfff0, 0x8000, 0x0010]));
    const frame = { bitsStored: 12, highBit: 15 };

    await decode(bytes, frame);
    const again = await decode(bytes, frame);

    expect(Array.from(again.pixelData)).toEqual([4095, 2048, 1]);
  });
});

// Guards: these pass before and after the fix.
describe('frames without stray bits', () => {
  it('keep signed and full 16 bit samples', async () => {
    const signed = await decode(
      bytesOf(Uint16Array.from([0x3fff, 0x2000, 0x1fff])),
      { pixelRepresentation: 1 }
    );
    const full = [0, 41249, 65535];
    const unsigned = await decode(bytesOf(Uint16Array.from(full)), {
      bitsStored: 16,
      highBit: 15,
    });

    expect(Array.from(signed.pixelData)).toEqual([-1, -8192, 8191]);
    expect(Array.from(unsigned.pixelData)).toEqual(full);
  });

  it.each([undefined, 12, 32])(
    'keep float samples when Bits Stored is %s',
    async (bitsStored) => {
      const samples = [1.5, 200.25, -3.75];
      const decoded = await decode(bytesOf(Float32Array.from(samples)), {
        bitsAllocated: 32,
        bitsStored,
        highBit: undefined,
        pixelRepresentation: undefined,
      });

      expect(Array.from(decoded.pixelData)).toEqual(samples);
    }
  );

  it('keep color samples and unpacked bits', async () => {
    const color = await decode(new Uint8Array([255, 128, 64]), {
      columns: 1,
      samplesPerPixel: 3,
      bitsAllocated: 8,
      bitsStored: 7,
      highBit: 6,
      photometricInterpretation: 'RGB',
    });
    const oneBit = await decode(new Uint8Array([0x05, 0x01]), {
      columns: 9,
      bitsAllocated: 1,
      bitsStored: 1,
      highBit: 0,
    });

    expect(Array.from(color.pixelData)).toEqual([255, 128, 64]);
    expect(Array.from(oneBit.pixelData)).toEqual([1, 0, 1, 0, 0, 0, 0, 0, 1]);
  });

  // The value 4096 overshoots a 12 bit field. A mask would make it 0.
  it.each(['51', '81', '90', '91', '201', '203', '112'])(
    'keep the overshoot of lossy or wavelet codec 4.%s',
    async (codec) => {
      const samples = [4095, 4096, 0];
      mockCodecSamples = Uint16Array.from(samples);
      const decoded = await decode(
        new Uint8Array(2),
        { bitsStored: 12, highBit: 11 },
        `1.2.840.10008.1.2.4.${codec}`
      );

      expect(Array.from(decoded.pixelData)).toEqual(samples);
    }
  );

  it('keep the aligned samples of a codec when High Bit is higher', async () => {
    const samples = [4095, 2048, 1];
    mockCodecSamples = Uint16Array.from(samples);
    const decoded = await decode(
      new Uint8Array(2),
      { bitsStored: 12, highBit: 15 },
      '1.2.840.10008.1.2.4.70'
    );

    expect(Array.from(decoded.pixelData)).toEqual(samples);
  });

  it('keep native samples when High Bit is below Bits Stored', async () => {
    const samples = [4095, 2048, 1];
    const decoded = await decode(bytesOf(Uint16Array.from(samples)), {
      bitsStored: 12,
      highBit: 7,
    });

    expect(Array.from(decoded.pixelData)).toEqual(samples);
  });
});

describe('getImageFrame', () => {
  it('hands High Bit to the decoder', () => {
    const provider = (type: string, imageId: string) =>
      type === 'imagePixelModule' && imageId === 'test:high-bit'
        ? { bitsAllocated: 16, bitsStored: 12, highBit: 15 }
        : undefined;
    metaData.addProvider(provider, 10000);

    try {
      expect(getImageFrame('test:high-bit').highBit).toBe(15);
    } finally {
      metaData.removeProvider(provider);
    }
  });
});
