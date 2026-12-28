import {
  Enums,
  metaData,
  registerDefaultProviders,
  utilities,
} from '@cornerstonejs/metadata';
import decodeLittleEndian from '../shared/decoders/decodeLittleEndian';
import decodeBigEndian from '../shared/decoders/decodeBigEndian';
import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

/** A 3x3 frame: with 3 samples at 8 bits it is 27 bytes, an odd length. */
function frame(overrides = {}) {
  return {
    rows: 3,
    columns: 3,
    samplesPerPixel: 3,
    bitsAllocated: 8,
    pixelRepresentation: 0,
    ...overrides,
  } as never;
}

/** The pixel bytes 1..count, followed by the pad byte when padded. */
function bytes(count: number, padded: boolean) {
  const out = new Uint8Array(count + (padded ? 1 : 0));
  for (let i = 0; i < count; i++) {
    out[i] = i + 1;
  }
  return out;
}

describe.each([
  ['decodeLittleEndian', decodeLittleEndian],
  ['decodeBigEndian', decodeBigEndian],
])('%s on native 8 bit frames', (_name, decode) => {
  it('drops the pad byte that makes an odd frame even', async () => {
    // Pixel Data is padded to an even length (PS3.5 7.1.1), and WADO-RS
    // servers can return the pad byte with the frame.
    const { pixelData } = await decode(frame(), bytes(27, true));

    expect(pixelData.length).toBe(27);
    expect(Array.from(pixelData)).toEqual(Array.from(bytes(27, false)));
  });

  it('keeps a frame of the native length as it is', async () => {
    const { pixelData } = await decode(frame(), bytes(27, false));

    expect(pixelData.length).toBe(27);
  });

  it.each([8, 16, 32])(
    'rejects a truncated %d-bit grayscale frame',
    async (bitsAllocated) => {
      const expected = (9 * bitsAllocated) / 8;
      await expect(
        decode(
          frame({ samplesPerPixel: 1, bitsAllocated }),
          bytes(expected - 1, false)
        )
      ).rejects.toThrow(`expected ${expected}`);
    }
  );

  it('keeps a shorter YBR_FULL_422 frame, which has two samples per pixel', async () => {
    const { pixelData } = await decode(
      frame({ photometricInterpretation: 'YBR_FULL_422' }),
      bytes(18, false)
    );

    expect(pixelData.length).toBe(18);
  });

  it('drops the pad byte of a YBR_FULL frame, and keeps 16 bit frames', async () => {
    const color = await decode(
      frame({ photometricInterpretation: 'YBR_FULL' }),
      bytes(27, true)
    );
    const gray16 = await decode(
      frame({ samplesPerPixel: 1, bitsAllocated: 16 }),
      bytes(18, false)
    );

    expect(color.pixelData.length).toBe(27);
    expect(gray16.pixelData.length).toBe(9);
  });
});

const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

function decodeNative(imageFrame, pixelData) {
  return decodeImageFrame(
    imageFrame,
    EXPLICIT_LITTLE_ENDIAN,
    pixelData,
    {},
    { preScale: { enabled: false } }
  );
}

describe('decodeImageFrame of native frames with an odd length', () => {
  it('leaves the pad byte out of the minimum of a grayscale frame', async () => {
    const pixels = new Uint8Array(65 * 65 + 1);
    for (let i = 0; i < 65 * 65; i++) {
      pixels[i] = 100 + (i % 101);
    }

    const decoded = await decodeNative(
      frame({
        rows: 65,
        columns: 65,
        samplesPerPixel: 1,
        bitsStored: 8,
        photometricInterpretation: 'MONOCHROME2',
      }),
      pixels
    );

    expect(decoded.pixelData.length).toBe(65 * 65);
    expect(decoded.smallestPixelValue).toBe(100);
    expect(decoded.largestPixelValue).toBe(200);
  });

  it('keeps one bit frames that the legacy loader has unpacked', async () => {
    const unpacked = [1, 0, 1, 1, 0, 0, 1, 0, 1];
    const decoded = await decodeNative(
      frame({ samplesPerPixel: 1, bitsAllocated: 1, bitsStored: 1 }),
      new Uint8Array(unpacked)
    );

    expect(Array.from(decoded.pixelData)).toEqual(unpacked);
  });
});

/** A Part 10 file, Explicit VR Little Endian, of one 3x3 RGB frame. */
function rgbFile() {
  const out: number[] = [];
  const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
  const us = (value: number) => [value & 0xff, value >> 8];
  const ul = (value: number) => [...us(value & 0xffff), ...us(value >>> 16)];
  const element = (group, tag, vr: string, value: number[]) => {
    const padded = value.length % 2 ? [...value, 0] : value;
    return [
      ...us(group),
      ...us(tag),
      ...ascii(vr),
      ...(vr === 'OB' ? [0, 0, ...ul(padded.length)] : us(padded.length)),
      ...padded,
    ];
  };

  const meta = [
    ...element(0x0002, 0x0001, 'OB', [0, 1]),
    ...element(0x0002, 0x0002, 'UI', ascii('1.2.840.10008.5.1.4.1.1.7')),
    ...element(0x0002, 0x0003, 'UI', ascii('1.2.3')),
    ...element(0x0002, 0x0010, 'UI', ascii(EXPLICIT_LITTLE_ENDIAN)),
  ];
  out.push(...new Array(128).fill(0), ...ascii('DICM'));
  out.push(...element(0x0002, 0x0000, 'UL', ul(meta.length)), ...meta);
  out.push(...element(0x0008, 0x0018, 'UI', ascii('1.2.3')));
  out.push(...element(0x0028, 0x0002, 'US', us(3)));
  out.push(...element(0x0028, 0x0004, 'CS', ascii('RGB ')));
  out.push(...element(0x0028, 0x0006, 'US', us(0)));
  out.push(...element(0x0028, 0x0010, 'US', us(3)));
  out.push(...element(0x0028, 0x0011, 'US', us(3)));
  out.push(...element(0x0028, 0x0100, 'US', us(8)));
  out.push(...element(0x0028, 0x0101, 'US', us(8)));
  out.push(...element(0x0028, 0x0102, 'US', us(7)));
  out.push(...element(0x0028, 0x0103, 'US', us(0)));
  const samples = Array.from(bytes(27, false));
  out.push(...element(0x7fe0, 0x0010, 'OB', samples));

  return new Uint8Array(out).buffer;
}

describe('a local file whose only frame has an odd length', () => {
  beforeEach(() => {
    metaData.removeAllProviders();
    registerDefaultProviders();
  });
  afterEach(() => metaData.removeAllProviders());

  it('decodes to its pixels, without the pad byte the parser hands over', async () => {
    const imageId = 'wadouri:https://example.com/odd.dcm';
    await utilities.addDicomPart10Instance(imageId, rgbFile());
    const { pixelData } = metaData.getTyped(
      Enums.MetadataModules.COMPRESSED_FRAME_DATA,
      imageId,
      { frameIndex: 0 }
    );
    const [data] = [pixelData].flat();
    const raw =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

    expect(raw.length).toBe(28);

    const decoded = await decodeNative(
      frame({ bitsStored: 8, photometricInterpretation: 'RGB' }),
      raw
    );

    expect(Array.from(decoded.pixelData)).toEqual(Array.from(bytes(27, false)));
  });
});
